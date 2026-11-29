import type { PublicKey } from '@solana/web3.js'
import type { Scan3dStartRequest, Scan3dStatus } from '../../shared/api-contract'
import { ApiError, friendlyError } from './errors'
import { preparePhoto, type PreparedPhoto } from './photo'
import { lsGet, lsSet } from './store'

/** Same limits as the API (app/api/_lib/scan3d.ts). */
export const SCAN3D_MIN_IMAGES = 2
export const SCAN3D_MAX_IMAGES = 8
/** What works best with VGGT: photos all around the item. The capture screen asks for at least this many. */
export const SCAN3D_RECOMMENDED_IMAGES = { min: 4, max: 8 } as const
export const SCAN3D_IMAGE_MAX_BYTES = 600 * 1024
/** The API's request body limit for ?op=3d-start. */
export const SCAN3D_BODY_LIMIT = 4 * 1024 * 1024
/** Per-photo size that always fits: 8 photos as base64 data URLs stay inside SCAN3D_BODY_LIMIT. */
export const SCAN3D_IMAGE_TARGET_BYTES = 360 * 1024
/** Per-photo size when a photo is taken (re-encoded smaller at send time if the set would not fit, see scanImageBudget). */
export const SCAN3D_CAPTURE_MAX_BYTES = 500 * 1024
/** Long side of a scan photo (the service works at 518 px; more only costs upload time). */
export const SCAN3D_IMAGE_MAX_SIDE = 1280
/** How often to poll GET ?op=3d-status while a scan runs (the API asks the service at most every 2 s). */
export const SCAN3D_POLL_MS = 3000
/** Polls slow down to this while the scan runs (scans take 1-2 minutes). */
export const SCAN3D_POLL_MAX_MS = 5000

/** The guided capture: one prompt per angle, in the order the photos are sent (the first is the model's front). */
export const SCAN3D_ANGLES = [
  { id: 'front', label: 'Front', hint: 'Straight on, the whole item in the frame.' },
  { id: 'back', label: 'Back', hint: 'Walk around to the opposite side.' },
  { id: 'left', label: 'Left side', hint: 'From the left, at the same height.' },
  { id: 'right', label: 'Right side', hint: 'From the right, at the same height.' },
  { id: 'top', label: 'Top', hint: 'From above, looking down at it.' },
  { id: 'corner', label: 'A corner', hint: 'Between the front and a side, a little higher.' },
] as const
/** Optional slots after the guided six, up to SCAN3D_MAX_IMAGES in all. */
export const SCAN3D_EXTRA_HINT = 'Any angle the others missed.'

/** The exact UTF-8 message the owner or issuer signs for a 3D scan (checked by POST /api/photo?op=3d-start). */
export const scan3dMessage = (item: string, imageHashes: string[], ts: number): string =>
  `TagiFi 3D v1\nitem:${item}\nimages:${imageHashes.join(',')}\nts:${ts}`

/** Room left in the body for the JSON keys, item, signer, signature and ts. */
const BODY_OVERHEAD = 2048
/** Characters of a data URL around the base64 payload ('data:image/jpeg;base64,', quotes and a comma). */
const DATA_URL_EXTRA = 32

/** Base64 data URL length of a photo of `bytes` bytes. */
export const dataUrlChars = (bytes: number): number => DATA_URL_EXTRA + Math.ceil(bytes / 3) * 4

/**
 * The largest each of `n` photos may be so the signed request fits SCAN3D_BODY_LIMIT (and the API's per-photo limit):
 * 500 KB for up to 6 photos, less for 7 or 8.
 */
export function scanImageBudget(n: number): number {
  const count = Math.max(1, Math.min(SCAN3D_MAX_IMAGES, Math.floor(n)))
  const perPhotoChars = Math.floor((SCAN3D_BODY_LIMIT - BODY_OVERHEAD) / count) - DATA_URL_EXTRA
  const fit = Math.floor(perPhotoChars / 4) * 3
  return Math.min(SCAN3D_CAPTURE_MAX_BYTES, SCAN3D_IMAGE_MAX_BYTES, fit)
}

/**
 * Resize and re-encode one scan photo: at most 1280 px on the long side, JPEG with the quality stepping down until it
 * fits `maxBytes` (WebP only if JPEG cannot fit). EXIF data such as GPS position is dropped.
 */
export const prepareScanImage = (file: File, maxBytes: number = SCAN3D_CAPTURE_MAX_BYTES): Promise<PreparedPhoto> =>
  preparePhoto(file, { maxBytes, maxSide: SCAN3D_IMAGE_MAX_SIDE })

/**
 * The photos to send, each within scanImageBudget(photos.length): a photo over the budget is re-encoded smaller from
 * its original file. Order is kept.
 */
export async function fitScanImages(
  shots: Array<{ file: File; photo: PreparedPhoto }>,
  prepare: (file: File, maxBytes: number) => Promise<PreparedPhoto> = prepareScanImage,
): Promise<PreparedPhoto[]> {
  const budget = scanImageBudget(shots.length)
  return Promise.all(shots.map(async (s) => (s.photo.bytes <= budget ? s.photo : prepare(s.file, budget))))
}

function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

/**
 * The signed body of POST /api/photo?op=3d-start for `images` (in order), signed now by the owner's (or the approved
 * issuer's) wallet. Send it with start3dScan() from lib/api.ts. Sign again for every attempt: each signature is used once.
 */
export async function signScan3d(
  item: string,
  images: PreparedPhoto[],
  signer: { publicKey: PublicKey; signMessage: (m: Uint8Array) => Promise<Uint8Array> },
): Promise<Scan3dStartRequest> {
  if (images.length < SCAN3D_MIN_IMAGES || images.length > SCAN3D_MAX_IMAGES)
    throw new Error(`Take ${SCAN3D_MIN_IMAGES} to ${SCAN3D_MAX_IMAGES} photos of the item.`)
  const ts = Date.now()
  const message = scan3dMessage(item, images.map((p) => p.sha256Hex), ts)
  const signature = await signer.signMessage(new TextEncoder().encode(message))
  return { item, images: images.map((p) => p.dataUrl), ts, signer: signer.publicKey.toBase58(), signature: toBase64(signature) }
}

// ---- progress ----

export const scanFinished = (s: Scan3dStatus): boolean => s === 'done' || s === 'error'

/**
 * Delay before the next status poll: 3 s, slowing to 5 s while the scan runs; after failed polls (network, server)
 * 5, 10, 20, then 30 s; at least 15 s while the page is hidden.
 */
export function pollDelay(polls: number, failures: number, hidden = false): number {
  const base = failures > 0 ? Math.min(30_000, 5000 * 2 ** (failures - 1)) : Math.min(SCAN3D_POLL_MAX_MS, SCAN3D_POLL_MS + polls * 250)
  return hidden ? Math.max(base, 15_000) : base
}

/** "0:42", "1:05", "12:30" */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** First and last hex characters of a model's sha256 ("model fingerprint"). */
export const shortFingerprint = (sha256: string): string => (sha256.length > 16 ? `${sha256.slice(0, 8)}…${sha256.slice(-4)}` : sha256)

/** Plain text for an error of the 3D scan flow (the API's own messages are already plain words). */
export function scan3dErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'REPLAY':
        return 'That signature was already used. Try again: your wallet will ask you to sign once more.'
      case 'SCAN3D_DISABLED':
        return '3D scans are not available on this server.'
      case 'SCAN3D_UNAVAILABLE':
        return 'The 3D scan service cannot be reached right now. Try again in a minute.'
      case 'TOO_LARGE':
        return 'The photos are too large to send together. Remove one photo and try again.'
      case 'NETWORK':
        return 'Could not reach TagiFi. Check your connection and try again.'
      case 'RATE_LIMITED':
      case 'NOT_ALLOWED':
      case 'BAD_IMAGE':
      case 'BAD_IMAGE_COUNT':
      case 'IMAGE_TOO_LARGE':
        return e.message
      default:
        return friendlyError(e)
    }
  }
  return friendlyError(e)
}

// ---- per-browser memory of scans started here (a reload resumes their progress) ----

const PENDING_KEY = 'tagifi:scan3d-pending'
/** A pending scan older than this is not resumed from memory (the API gives up on scans after 20 minutes). */
const PENDING_MAX_AGE_MS = 30 * 60 * 1000
const MAX_PENDING = 20

export interface PendingScan {
  scanId: string
  /** client clock, unix ms, when the scan was started */
  at: number
}

function readPending(): Record<string, PendingScan> {
  try {
    const v = JSON.parse(lsGet(PENDING_KEY) ?? '{}') as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, PendingScan> = {}
    for (const [k, p] of Object.entries(v as Record<string, unknown>)) {
      const r = p as Partial<PendingScan> | null
      if (r && typeof r.scanId === 'string' && /^[0-9a-f]{32}$/.test(r.scanId) && typeof r.at === 'number') out[k] = { scanId: r.scanId, at: r.at }
    }
    return out
  } catch {
    return {}
  }
}

/** The scan this browser started for `item`, if it may still be running. */
export function pendingScan(item: string, now = Date.now()): PendingScan | null {
  const p = readPending()[item]
  return p && now - p.at < PENDING_MAX_AGE_MS ? p : null
}

export function rememberPendingScan(item: string, scanId: string, at = Date.now()): void {
  const all = readPending()
  delete all[item]
  all[item] = { scanId, at }
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PENDING))) delete all[k]
  lsSet(PENDING_KEY, JSON.stringify(all))
}

export function forgetPendingScan(item: string, scanId?: string): void {
  const all = readPending()
  if (!all[item] || (scanId && all[item].scanId !== scanId)) return
  delete all[item]
  lsSet(PENDING_KEY, JSON.stringify(all))
}
