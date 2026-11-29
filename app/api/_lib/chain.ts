import { PublicKey } from '@solana/web3.js'
import { e, offlineMode, rpcUrl } from './config.js'
import { SALE_WINDOW_SECS } from './program-constants.js'
import { IDL_PROGRAM_ID } from './program-id.js'
import { ApiError, base58Encode, sha256, u32le } from './util.js'

/** Program id: env override, else the IDL address (generated into program-id.ts by scripts/sync-idl.mjs). */
export function programId(): PublicKey {
  return new PublicKey(e('HALISI_PROGRAM_ID') ?? IDL_PROGRAM_ID)
}

export const itemPda = (chipHash: Uint8Array): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from('item'), chipHash], programId())[0]
export const salePda = (item: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from('sale'), item.toBuffer()], programId())[0]
/** Issuer account of an issuer authority wallet (Item.issuer holds the authority, not this PDA). */
export const issuerPda = (authority: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from('issuer'), authority.toBuffer()], programId())[0]

/** TransferRecord PDA ["xfer", item, index u32 LE]: the item's index-th ownership record (0 = registration). */
export const xferPda = (item: PublicKey, index: number): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from('xfer'), item.toBuffer(), u32le(index)], programId())[0]

/** Config PDA ["config"]: the program's admin, tap verifier, payment oracle and USDC mint. */
export const configPda = (): PublicKey => PublicKey.findProgramAddressSync([Buffer.from('config')], programId())[0]

export const RPC_TIMEOUT_MS = 8_000

/**
 * A failed RPC call. `detail` is a short code only (a system error code such as ECONNREFUSED / ENOTFOUND /
 * ERR_INVALID_URL, TIMEOUT, or HTTP_<status>), for /api/health: never the URL (it holds the Helius key), a host or
 * a server message.
 */
export class RpcError extends ApiError {
  constructor(code: 'RPC_UNAVAILABLE' | 'RPC_ERROR', message: string, public detail?: string) {
    super(503, code, message)
  }
}

/** The short code of a fetch() failure: undici wraps the system error as `cause` (TypeError('fetch failed')). */
function fetchFailureCode(err: unknown): string | undefined {
  let e: unknown = err
  for (let i = 0; e && typeof e === 'object' && i < 4; i++, e = (e as { cause?: unknown }).cause) {
    const { name, code } = e as { name?: unknown; code?: unknown }
    if (name === 'TimeoutError' || name === 'AbortError') return 'TIMEOUT'
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)) return code
  }
  return undefined
}

/** A JSON-RPC call to the server's RPC (config.ts rpcSetting): 503 MISCONFIGURED, RPC_UNAVAILABLE or RPC_ERROR on failure. */
export const rpcCall = <T>(method: string, params: unknown[], opts?: { timeoutMs?: number }): Promise<T> => rpc<T>(method, params, opts?.timeoutMs)

async function rpc<T>(method: string, params: unknown[], timeoutMs = RPC_TIMEOUT_MS): Promise<T> {
  const url = rpcUrl() // 503 MISCONFIGURED (names only) when SOLANA_RPC_URL is missing or not a usable URL
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new RpcError('RPC_UNAVAILABLE', 'Solana RPC is unreachable', fetchFailureCode(err))
  }
  const j = (await res.json().catch(() => ({}))) as { result?: T; error?: { message: string } }
  if (!res.ok || j.error)
    throw new RpcError('RPC_ERROR', `Solana RPC error: ${j.error?.message ?? res.status}`, res.ok ? 'JSONRPC_ERROR' : `HTTP_${res.status}`)
  return j.result as T
}

/** Finalized slot (lags the tip by ~32 slots, so it never exceeds the on-chain clock). */
export async function currentSlot(): Promise<number> {
  if (offlineMode()) return Math.floor(Date.now() / 400)
  return rpc<number>('getSlot', [{ commitment: 'finalized' }])
}

export async function getAccountData(pubkey: PublicKey): Promise<Buffer | null> {
  if (offlineMode()) return null
  const r = await rpc<{ value: { data: [string, string]; owner: string } | null }>('getAccountInfo', [
    pubkey.toBase58(),
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  if (!r.value) return null
  if (r.value.owner !== programId().toBase58()) return null
  return Buffer.from(r.value.data[0], 'base64')
}

export interface ChainItem {
  chipHash: string
  issuer: string
  owner: string
  stolen: boolean
  lastCounter: number
  transferCount: number
}

const disc = (name: string): Buffer => sha256(Buffer.from(`account:${name}`)).subarray(0, 8) as Buffer

function readStr(b: Buffer, o: number): [string, number] {
  const n = b.readUInt32LE(o)
  return [b.toString('utf8', o + 4, o + 4 + n), o + 4 + n]
}

/** Borsh layout of the Item account (spec field order). No Anchor client needed in the serverless functions. */
export function decodeItemManual(data: Buffer): ChainItem {
  if (!data.subarray(0, 8).equals(disc('Item'))) throw new Error('not an Item account')
  let o = 8
  const chipHash = data.subarray(o, o + 32).toString('hex'); o += 32
  const issuer = base58Encode(data.subarray(o, o + 32)); o += 32
  const owner = base58Encode(data.subarray(o, o + 32)); o += 32
  const status = data[o]; o += 1
  ;[, o] = readStr(data, o) // name
  ;[, o] = readStr(data, o) // category
  o += 32 // serial_hash
  const lastCounter = data.readUInt32LE(o); o += 4
  const transferCount = data.readUInt32LE(o)
  return { chipHash, issuer, owner, stolen: status === 1, lastCounter, transferCount }
}

/** Item decoder (the layout is checked against the real IDL in test/api.test.ts). */
export async function decodeItem(data: Buffer): Promise<ChainItem> {
  return decodeItemManual(data)
}

export interface ChainIssuer {
  authority: string
  approved: boolean
}

/** Issuer: disc | authority(32) | name (u32 len + bytes) | approved u8 | items u32 | bump */
export function decodeIssuer(data: Buffer): ChainIssuer {
  if (!data.subarray(0, 8).equals(disc('Issuer'))) throw new Error('not an Issuer account')
  const authority = base58Encode(data.subarray(8, 40))
  const [, o] = readStr(data, 40) // name
  if (o >= data.length) throw new Error('truncated Issuer account')
  return { authority, approved: data[o] === 1 }
}

/** Config: disc | admin(32) | tap_verifier(32) | payment_oracle(32) | usdc_mint(32) | max_age u64 | bump. */
export function decodeConfig(data: Buffer): { admin: string; tapVerifier: string; paymentOracle: string; usdcMint: string } {
  if (!data.subarray(0, 8).equals(disc('Config')) || data.length < 136) throw new Error('not a Config account')
  return {
    admin: base58Encode(data.subarray(8, 40)),
    tapVerifier: base58Encode(data.subarray(40, 72)),
    paymentOracle: base58Encode(data.subarray(72, 104)),
    usdcMint: base58Encode(data.subarray(104, 136)),
  }
}

/** The item's display fields (name, category), which ChainItem leaves out. */
export function decodeItemMeta(data: Buffer): { name: string; category: string } {
  if (!data.subarray(0, 8).equals(disc('Item'))) throw new Error('not an Item account')
  const [name, o] = readStr(data, 8 + 32 * 3 + 1)
  const [category] = readStr(data, o)
  return { name, category }
}

/** The Item account at its PDA (null when absent), with its display fields. */
export async function fetchItemAt(item: PublicKey): Promise<(ChainItem & { name: string; category: string }) | null> {
  const data = await getAccountData(item)
  if (!data) return null
  return { ...(await decodeItem(data)), ...decodeItemMeta(data) }
}

export async function fetchItem(chipHash: Uint8Array): Promise<ChainItem | null> {
  const data = await getAccountData(itemPda(chipHash))
  return data ? decodeItem(data) : null
}

export interface ChainSale {
  item: string
  seller: string
  priceUsdc: bigint
  priceKes: bigint
  createdTs: number // unix seconds (chain clock) of list_for_sale: starts the payment window
  /** The payment window chosen at listing time: SALE_WINDOW_SECS (in person) or DELIVERY_WINDOW_SECS (delivery). */
  windowSecs: number
  /** The only wallet that may pay (base58), or null when anyone may (Pubkey::default() on-chain). */
  reservedBuyer: string | null
}

/** Byte length of a Sale account: 8 disc + 32 + 32 + 8 + 8 + 8 + 1 bump + 8 window_secs + 32 reserved_buyer. */
export const SALE_LEN = 137
/** Before window_secs / reserved_buyer were appended (no such account exists on devnet any more). */
const SALE_LEN_V1 = 97

/**
 * Sale: disc | item(32) | seller(32) | price_usdc u64 | price_kes u64 | created_ts i64 | bump | window_secs i64 |
 * reserved_buyer(32). A shorter, older account reads as an in-person sale open to anyone.
 */
export function decodeSale(data: Buffer): ChainSale {
  if (!data.subarray(0, 8).equals(disc('Sale'))) throw new Error('not a Sale account')
  if (data.length < SALE_LEN_V1) throw new Error('truncated Sale account')
  const full = data.length >= SALE_LEN
  const reserved = full ? data.subarray(105, 137) : null
  return {
    item: base58Encode(data.subarray(8, 40)),
    seller: base58Encode(data.subarray(40, 72)),
    priceUsdc: data.readBigUInt64LE(72),
    priceKes: data.readBigUInt64LE(80),
    createdTs: Number(data.readBigInt64LE(88)),
    windowSecs: full ? Number(data.readBigInt64LE(97)) : SALE_WINDOW_SECS,
    reservedBuyer: reserved && reserved.some((b) => b !== 0) ? base58Encode(reserved) : null,
  }
}

export async function fetchSale(sale: PublicKey): Promise<ChainSale | null> {
  const data = await getAccountData(sale)
  return data ? decodeSale(data) : null
}

// ---- listings and the clock for their payment window (the window rules are in sale-window.ts) ----

/** Where listings and the clock for their payment window come from. */
export interface SaleSource {
  now(): number // unix ms
  fetchSale(sale: PublicKey): Promise<ChainSale | null>
}
let saleSourceOverride: SaleSource | null = null

/** Tests only: read listings and time from `s` instead of the chain (offline mode has no chain). null restores the default. */
export function setSaleSource(s: SaleSource | null): void {
  saleSourceOverride = s
}

/**
 * The listing at `sale` (null when the item is not listed) and the time to judge its window by. Returns null when there
 * is no chain to ask (offline mode): the caller then skips the sale checks, and the program still enforces them.
 */
export async function readListing(sale: PublicKey): Promise<{ sale: ChainSale | null; nowMs: number } | null> {
  const src = saleSourceOverride ?? (offlineMode() ? null : { now: () => Date.now(), fetchSale })
  if (!src) return null
  const s = await src.fetchSale(sale)
  return { sale: s, nowMs: src.now() }
}

// ---- ownership records (TransferRecord) ----

/** TransferKind, in the program's variant order. */
export const TRANSFER_KINDS = ['Register', 'Gift', 'SaleUsdc', 'SaleMpesa'] as const
export type TransferKind = (typeof TRANSFER_KINDS)[number]

export interface ChainTransfer {
  item: string
  index: number
  from: string
  to: string
  kind: TransferKind
  priceUsdc: bigint
  priceKes: bigint
  /** unix seconds, chain clock */
  ts: number
  slot: number
}

/**
 * TransferRecord: disc | item(32) | index u32 | from(32) | to(32) | kind u8 | price_usdc u64 | price_kes u64 | ts i64 |
 * slot u64 | bump (142 bytes; checked against the IDL in test/wallet-orders.test.ts).
 */
export function decodeTransferRecord(data: Buffer): ChainTransfer {
  if (!data.subarray(0, 8).equals(disc('TransferRecord')) || data.length < 141) throw new Error('not a TransferRecord account')
  const kind = TRANSFER_KINDS[data[108]]
  if (!kind) throw new Error('unknown transfer kind')
  return {
    item: base58Encode(data.subarray(8, 40)),
    index: data.readUInt32LE(40),
    from: base58Encode(data.subarray(44, 76)),
    to: base58Encode(data.subarray(76, 108)),
    kind,
    priceUsdc: data.readBigUInt64LE(109),
    priceKes: data.readBigUInt64LE(117),
    ts: Number(data.readBigInt64LE(125)),
    slot: Number(data.readBigUInt64LE(133)),
  }
}

/** The item's index-th TransferRecord (null when absent or offline). */
export async function fetchTransferRecord(item: PublicKey, index: number): Promise<ChainTransfer | null> {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) return null
  const data = await getAccountData(xferPda(item, index))
  return data ? decodeTransferRecord(data) : null
}
