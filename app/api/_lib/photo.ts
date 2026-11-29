import nacl from 'tweetnacl'
import type { PhotoUploadResponse } from '../../shared/api-contract.js'
import { PublicKey } from '@solana/web3.js'
import { pubkeyBytes } from './attestation.js'
import { decodeIssuer, decodeItem, getAccountData, issuerPda } from './chain.js'
import type { ChainItem } from './chain.js'
import { getStore } from './store.js'
import { ApiError, base58Encode, bytesToHex, sha256 } from './util.js'

/** Largest accepted photo, decoded. The client resizes to 800 px and re-encodes to fit. */
export const PHOTO_MAX_BYTES = 150 * 1024
/** Request body limit for POST /api/photo only (a 150 KB image is ~200 KB as a base64 data URL). */
export const PHOTO_BODY_LIMIT = 256 * 1024
/** How old the signed timestamp may be. */
export const PHOTO_TS_WINDOW_MS = 5 * 60 * 1000
/**
 * How far ahead of the server clock the signed timestamp may be. Kept small: a far-future ts plus the PHOTO_NEWER
 * check would let a previous owner (or the issuer) block the next owner's upload until that time.
 */
export const PHOTO_TS_FUTURE_SKEW_MS = 60_000

export type PhotoMime = 'image/jpeg' | 'image/webp'

/** What the store keeps under photo:<item> (no TTL). */
export interface StoredPhoto {
  mime: PhotoMime
  b64: string
  sha256: string
  /** base58 wallet that signed the upload (the owner or the approved issuer at that time). */
  by: string
  /** The signed timestamp, unix ms. */
  ts: number
}

export const photoKey = (item: string): string => `photo:${item}`

/** The exact UTF-8 message the owner or issuer signs (same text as app/src/lib/photo.ts). */
export const photoMessage = (item: string, sha256Hex: string, ts: number): string =>
  `Halisi photo v1\nitem:${item}\nsha256:${sha256Hex}\nts:${ts}`

/** What decides who may set an item's photo, read from the chain at upload time. */
export interface PhotoItemInfo {
  owner: string
  /** Item.issuer: the issuer's authority wallet (set once by register_item, never changes). */
  issuer: string
  /** Issuer.approved of that authority now: false once the admin revoked it, or when its Issuer account is missing. */
  issuerApproved: boolean
  /** Item.transfer_count: 1 after register_item, one more for every transfer or sale. */
  transferCount: number
}
export type ItemLookup = (item: string) => Promise<PhotoItemInfo | null>

export type PhotoRole = 'owner' | 'issuer'

/**
 * Who `wallet` is for an item's photo. The current owner may always set it. The issuer may set it only while the
 * admin still approves it and the item has not changed hands since registration (the catalog photo of a new item);
 * a revoked issuer, or the issuer of an item that has since been transferred or sold, has no say over it any more.
 * Same rule as issuerMaySetPhoto in app/src/lib/photo.ts.
 */
export function photoRole(info: PhotoItemInfo, wallet: string): PhotoRole | null {
  if (wallet === info.owner) return 'owner'
  if (wallet === info.issuer && info.issuerApproved && info.transferCount <= 1) return 'issuer'
  return null
}

/** Whether a photo stored by `holder` outranks a new upload by `uploader` (the owner outranks the issuer). */
const outranks = (holder: PhotoRole | null, uploader: PhotoRole): boolean =>
  holder === 'owner' || (holder === 'issuer' && uploader === 'issuer')

/** Issuer.approved of `authority` on chain. RPC failures propagate (503); a missing or foreign account is not approved. */
async function readIssuerApproved(authority: string): Promise<boolean> {
  const data = await getAccountData(issuerPda(new PublicKey(authority)))
  if (!data) return false
  try {
    const iss = decodeIssuer(data)
    return iss.authority === authority && iss.approved
  } catch {
    return false
  }
}

/** Reads the Item account at `item` (and its issuer's approval) from the chain. Null when there is no such Item. */
const chainLookup: ItemLookup = async (item) => {
  const data = await getAccountData(new PublicKey(item))
  if (!data) return null
  let it: ChainItem
  try {
    it = await decodeItem(data)
  } catch {
    return null // another Halisi account type (Sale, Issuer, ...) at that address
  }
  return { owner: it.owner, issuer: it.issuer, issuerApproved: await readIssuerApproved(it.issuer), transferCount: it.transferCount }
}

let lookupItem: ItemLookup = chainLookup

/** Replace the chain lookup (tests run with HALISI_OFFLINE=1, where there is no chain). Null restores it. */
export function setItemLookup(fn: ItemLookup | null): void {
  lookupItem = fn ?? chainLookup
}

/** Who may act for `item` now (owner, issuer, approval, transfer count), from the chain or the injected lookup. */
export const itemInfo = (item: string): Promise<PhotoItemInfo | null> => lookupItem(item)

/** A base58 public key in its canonical spelling (the store key and the signed message use this form). */
export function normalizeItem(v: unknown): string {
  if (typeof v !== 'string') throw new ApiError(400, 'BAD_ITEM', 'item must be an item address')
  try {
    return base58Encode(pubkeyBytes(v, 'item'))
  } catch {
    throw new ApiError(400, 'BAD_ITEM', 'item must be an item address')
  }
}

const PREFIX_CHARS = 'data:image/jpeg;base64,'.length // image/webp has the same length
const MAX_DATA_URL_CHARS = PREFIX_CHARS + Math.ceil(PHOTO_MAX_BYTES / 3) * 4
const DATA_URL = /^data:(image\/(?:jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/

const tooLarge = () => new ApiError(413, 'IMAGE_TOO_LARGE', 'The photo is too large (150 KB at most)')
const badImage = (msg = 'image must be a JPEG or WebP data URL') => new ApiError(400, 'BAD_IMAGE', msg)

function magicMatches(mime: PhotoMime, b: Buffer): boolean {
  if (mime === 'image/jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  return b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
}

/** Parse and check a JPEG / WebP data URL: size before and after decoding, canonical base64, magic bytes. */
export function parseImage(v: unknown): { mime: PhotoMime; bytes: Buffer; b64: string } {
  if (typeof v !== 'string') throw badImage()
  if (v.length > MAX_DATA_URL_CHARS) throw tooLarge() // before any regex or decoding
  const m = DATA_URL.exec(v)
  if (!m) throw badImage()
  const mime = m[1] as PhotoMime
  const b64 = m[2]
  if (!b64.length || b64.length % 4) throw badImage('The image data is not valid base64')
  const bytes = Buffer.from(b64, 'base64')
  if (bytes.toString('base64') !== b64) throw badImage('The image data is not valid base64')
  if (bytes.length > PHOTO_MAX_BYTES) throw tooLarge()
  if (!magicMatches(mime, bytes)) throw badImage(`The image content is not ${mime === 'image/jpeg' ? 'a JPEG' : 'a WebP'} image`)
  return { mime, bytes, b64 }
}

/** The signer's public key (canonical base58 and bytes), or BAD_SIGNER. */
export function signerKey(v: unknown): { base58: string; bytes: Buffer } {
  if (typeof v !== 'string') throw new ApiError(400, 'BAD_SIGNER', 'signer must be a wallet address')
  let bytes: Buffer
  try {
    bytes = pubkeyBytes(v, 'signer')
  } catch {
    throw new ApiError(400, 'BAD_SIGNER', 'signer must be a wallet address')
  }
  return { base58: base58Encode(bytes), bytes }
}

/** The order of the Ed25519 group: a signature's S must be below it. */
const ED25519_L = 2n ** 252n + 27742317777372353535851937790883648493n

/** Whether a signature's S (bytes 32..63, little-endian) is canonical, S < L (tweetnacl's verify does not check it). */
export function canonicalS(sig: Uint8Array): boolean {
  let s = 0n
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(sig[i])
  return s < ED25519_L
}

/**
 * A base64 64-byte Ed25519 signature with a canonical S, or BAD_SIGNATURE ("The <what> signature is not valid").
 * S + k*L verifies too, so without the S check one signed request would have several spellings.
 */
export function signatureBytes(v: unknown, what = 'photo'): Buffer {
  const bad = () => new ApiError(400, 'BAD_SIGNATURE', `The ${what} signature is not valid`)
  if (typeof v !== 'string' || v.length !== 88 || !/^[A-Za-z0-9+/]{86}==$/.test(v)) throw bad()
  const b = Buffer.from(v, 'base64')
  if (b.length !== 64 || !canonicalS(b)) throw bad()
  return b
}

/** A signed unix-ms timestamp within PHOTO_TS_WINDOW_MS back and PHOTO_TS_FUTURE_SKEW_MS ahead, or BAD_TS / STALE_TS. */
export function checkTs(v: unknown, nowMs: number, what = 'photo'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new ApiError(400, 'BAD_TS', 'ts must be a unix time in milliseconds')
  if (nowMs - v > PHOTO_TS_WINDOW_MS || v - nowMs > PHOTO_TS_FUTURE_SKEW_MS)
    throw new ApiError(400, 'STALE_TS', `The ${what} signature has expired. Check the device clock and try again.`)
  return v
}

/**
 * POST /api/photo body: {item, image, ts, signer, signature}. Cheap checks first, then the signature, and only then
 * the chain read, so forged requests never cost an RPC call.
 */
export async function savePhoto(b: Record<string, unknown>, nowMs = Date.now()): Promise<PhotoUploadResponse> {
  const item = normalizeItem(b.item)
  const signer = signerKey(b.signer)
  const ts = checkTs(b.ts, nowMs)
  const signature = signatureBytes(b.signature)
  const img = parseImage(b.image)
  const hash = bytesToHex(sha256(img.bytes))

  const msg = Buffer.from(photoMessage(item, hash, ts), 'utf8')
  if (!nacl.sign.detached.verify(msg, signature, signer.bytes))
    throw new ApiError(401, 'BAD_SIGNATURE', 'The photo signature is not valid')

  const info = await lookupItem(item)
  if (!info) throw new ApiError(404, 'NO_ITEM', 'This item is not registered')
  const role = photoRole(info, signer.base58)
  if (!role)
    throw new ApiError(403, 'NOT_ALLOWED', "Only the item's owner (or its approved issuer, until the item first changes hands) can set its photo")

  const store = getStore()
  const key = photoKey(item)
  // A replayed older upload cannot replace a newer photo while the newer photo's signer still outranks the uploader.
  // A newer photo left by someone who has lost their say (a former owner who future-dated an upload just before a
  // sale, a revoked issuer) does not block the current owner.
  const existing = await store.get<StoredPhoto>(key)
  if (existing && existing.ts > ts && outranks(photoRole(info, existing.by), role))
    throw new ApiError(409, 'PHOTO_NEWER', 'A newer photo was already uploaded for this item')

  const rec: StoredPhoto = { mime: img.mime, b64: img.b64, sha256: hash, by: signer.base58, ts }
  await store.set(key, rec)
  return { sha256: hash }
}

/** The stored photo of `item` (any spelling of the address), or null. */
export async function loadPhoto(item: unknown): Promise<{ mime: PhotoMime; bytes: Buffer; sha256: string } | null> {
  const p = await getStore().get<StoredPhoto>(photoKey(normalizeItem(item)))
  if (!p || (p.mime !== 'image/jpeg' && p.mime !== 'image/webp') || typeof p.b64 !== 'string') return null
  return { mime: p.mime, bytes: Buffer.from(p.b64, 'base64'), sha256: p.sha256 }
}
