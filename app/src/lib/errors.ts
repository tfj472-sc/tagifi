import type { ApiErrorCode } from '../../shared/api-contract'
import idl from '../program/idl/halisi.json'
import { DELIVERY_WINDOW, SALE_WINDOW } from './sale'
import { HANDOFF } from './tapPolicy'

const BY_CODE = new Map<number, string>((idl.errors as { code: number; name: string }[]).map((e) => [e.code, e.name]))

export const ERROR_TEXT: Record<string, string> = {
  Unauthorized: 'This wallet is not allowed to do that.',
  IssuerNotApproved: 'This issuer has not been approved by the admin yet.',
  ItemStolen: 'This item is reported stolen, so it cannot be transferred, listed or sold.',
  NotOwner: 'Only the current owner can do that.',
  SaleActive: 'The item is listed for sale. Cancel the sale first.',
  NoSale: 'This item is not for sale.',
  StaleCounter: 'That tap was already used. Tap the chip again to get a fresh one.',
  StaleAttestation: 'The tap is too old. Tap the chip again and retry right away.',
  BadEd25519Instruction: 'A signature instruction was malformed.',
  BadAttestation: 'The tap proof does not match this item, action or wallet. Tap the chip again.',
  UnknownVerifier: 'The tap or payment proof was signed by an unknown key.',
  MissingAttestation: 'A required tap or payment proof is missing from the transaction.',
  PriceMismatch: 'The payment amount does not match the listed price.',
  InvalidParams: 'Some values are invalid (check lengths, prices and the new owner).',
  // The program does not say which window (in person or delivery) a listing had.
  SaleExpired: 'The payment window has closed. Ask the seller to reopen the sale.',
  InvalidWindow: `A sale is open for ${SALE_WINDOW.long} (in person) or ${DELIVERY_WINDOW.long} (delivery), nothing else.`,
  NotReservedBuyer: 'This sale is reserved for another buyer. Only the wallet the seller chose can pay.',
}

/** Circle's faucet for devnet USDC (choose Solana Devnet there). */
export const USDC_FAUCET_URL = 'https://faucet.circle.com'
const USDC_FAUCET_HOST = 'faucet.circle.com'

/** Solana's faucet for devnet SOL (network fees). */
export const SOL_FAUCET_URL = 'https://faucet.solana.com'
const SOL_FAUCET_HOST = 'faucet.solana.com'

/**
 * Where to get SOL by hand. On devnet: Solana's faucet, which the account menu of a Privy build (top right) also links
 * to (`walletMenu`; the plain wallet button of a build without Privy has no such item). On a local validator: the
 * account menu's "Get test SOL", or `solana airdrop`.
 */
export function solHelp(where: { cluster: 'devnet' | 'localnet'; walletMenu: boolean }): string {
  if (where.cluster === 'localnet')
    return where.walletMenu ? 'Use "Get test SOL" in the wallet menu (top right), then try again.' : 'Airdrop test SOL to it on the local validator (solana airdrop), then try again.'
  return `Get devnet SOL at ${SOL_FAUCET_HOST}${where.walletMenu ? ' (also "Get devnet SOL" in the wallet menu, top right)' : ''}, then try again.`
}

/**
 * The devnet help of the deployed app (a Privy build), for the backstop texts below. They show only when the top-up
 * before the transaction did not happen; on a local validator it always does (an airdrop), so they never show there.
 */
export const SOL_HELP = solHelp({ cluster: 'devnet', walletMenu: true })

/**
 * The backstop for a transaction whose fee payer has no SOL at all (the simulation fails with AccountNotFound: the
 * wallet does not exist on chain yet). useSendTx tops a new wallet up first (lib/feeGuard.ts), so this shows only when
 * that was not possible.
 */
export const NO_SOL_TEXT = `Your wallet has no SOL for network fees yet. ${SOL_HELP}`
export const LOW_SOL_TEXT = `Your wallet does not have enough SOL for this transaction (the network fee and the rent of the record it creates). ${SOL_HELP}`

/** Plain text for the API error codes users meet; any other code shows the API's own message. */
export const API_TEXT: Partial<Record<ApiErrorCode, string>> = {
  REPLAY: 'This tap link was already used. Tap the chip again (shared links and screenshots cannot be re-verified).',
  STALE_COUNTER: 'This tap is older than the latest on-chain activity. Tap the chip again.',
  BAD_CMAC: 'The chip signature is not valid: this is NOT a genuine TagiFi chip (or the keys differ).',
  BAD_PICC: 'This link does not hold valid TagiFi chip data. Scan the chip itself, not a copied or edited link.',
  BAD_SIG: 'The sticker signature is not valid.',
  ITEM_EXISTS: 'This chip is already registered.',
  UNKNOWN_ITEM: 'This chip is not registered yet.',
  ITEM_MISMATCH: 'That chip does not belong to this item. Tap the right chip.',
  NO_ACTOR: 'Connect a wallet first.',
  RPC_UNAVAILABLE: 'The Solana RPC is not reachable right now.',
  SIM_DISABLED: 'The simulator is disabled on this server.',
  ITEM_STOLEN: 'This item is reported stolen. It cannot be transferred or sold.',
  STICKER_REGISTERED: 'This sticker is already registered, so its URL is not issued again. Use the URL already written on it.',
  HANDOFF_EXPIRED: `This tap was checked more than ${HANDOFF.long} ago. Tap the chip again.`,
  MPESA_DISABLED: 'M-Pesa is turned off here. Pay with USDC from your wallet instead.',
  NO_USDC_PRICE: 'This listing has no USDC price, so it cannot be bought here yet. Ask the seller to add one.',
  NEED_TAP: 'Tap the chip first: an M-Pesa request needs a fresh tap of the item.',
  BAD_TAP: 'The tap does not match this item or wallet. Tap the chip again.',
  TAP_EXPIRED: 'Your tap is too old. Tap the chip again.',
  RATE_LIMITED: 'Too many requests. Wait a minute and try again.',
  MISCONFIGURED: 'The server is missing required settings. Ask the operator to check /api/health.',
  DB_UNAVAILABLE: 'The database is not reachable just now. Try again in a moment.',
  STORE_REQUIRED: 'The server has no shared store configured (Upstash). Ask the operator to check /api/health.',
  BAD_ORIGIN: 'This request came from another site and was refused.',
  // SALE_EXPIRED is not mapped: the API's message names the listing's own window ("The 10-minute payment window has
  // closed..." in person, "The 24-hour ..." for a delivery), in the same words as SALE_WINDOW / DELIVERY_WINDOW.
  NO_SALE: 'This item is not for sale (any more).',
  NOT_OWNER: 'Only the owner can sell this item. Connect the owner’s wallet and tap the chip again.',
  NOT_RESERVED_BUYER: 'This sale is reserved for another buyer. Only the wallet the seller chose can pay.',
  BIZ_CHANGED: 'The application changed after you opened it. Reload the list and review it again.',
}

/** An error from the API (code: an ApiErrorCode) or from reaching it (NETWORK, BAD_RESPONSE, ERROR). */
export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

/**
 * API errors that mean "this tap URL is spent" (by another tab, an earlier action, or the hand-off timing out): a new
 * tap of the chip still works, so the UI asks for one instead of showing an error.
 */
const SPENT_TAP_CODES: readonly string[] = ['REPLAY', 'HANDOFF_EXPIRED', 'STALE_COUNTER'] satisfies ApiErrorCode[]
export const isSpentTapError = (e: unknown): boolean => e instanceof ApiError && SPENT_TAP_CODES.includes(e.code)

/**
 * Errors that say nothing about the chip: the API, its Solana RPC, store, database or settings could not do the check
 * just now (or the API could not be reached). /api/tap refuses these before it claims the tap, so the same link can be
 * checked again. A check page shows them as "could not check right now", never as a rejected tap.
 */
const SERVICE_CODES: readonly string[] = [
  ...(['RPC_UNAVAILABLE', 'RPC_ERROR', 'MISCONFIGURED', 'STORE_REQUIRED', 'DB_UNAVAILABLE', 'RATE_LIMITED', 'INTERNAL'] satisfies ApiErrorCode[]),
  'NETWORK', // lib/api.ts: fetch() failed
  'BAD_RESPONSE', // lib/api.ts: not a JSON answer (a platform error page)
]
export const isServiceError = (e: unknown): boolean => e instanceof ApiError && SERVICE_CODES.includes(e.code)

/**
 * Why a wallet could not get the SOL a transaction needs before it is sent (lib/feeGuard.ts): no top-up on this
 * server, logged out, no profile yet, another wallet than the profile's, the one free top-up already used, or it has
 * the top-up service cannot send it just now (its limits, or it is down), or it has not arrived. The message says what
 * to do.
 */
export type FeeReason = 'NO_SPONSOR' | 'LOG_IN' | 'NO_PROFILE' | 'PROFILE_UNREADABLE' | 'OTHER_WALLET' | 'SPONSOR_USED' | 'SPONSOR_BUSY' | 'NOT_ARRIVED'

export class FeeError extends Error {
  reason: FeeReason
  constructor(reason: FeeReason, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'FeeError'
    this.reason = reason
  }
}

/**
 * The wallet needs the free SOL top-up and the user has no TagiFi profile, which the top-up needs: the buy flow shows
 * its short profile form (components/buy/QuickProfile.tsx), every other page links to #/account.
 */
export class NeedProfileError extends FeeError {
  constructor(message = 'Your wallet needs a little SOL for network fees. Save your name and phone once on the Account page (#/account) and TagiFi sends it free devnet SOL. Then try again.') {
    super('NO_PROFILE', message)
    this.name = 'NeedProfileError'
  }
}

export class TxError extends Error {
  logs: string[]
  codeName?: string
  constructor(message: string, logs: string[] = [], codeName?: string) {
    super(message)
    this.name = 'TxError'
    this.logs = logs
    this.codeName = codeName
  }
}

/** Find a program error name in a simulation err object / logs / message text. */
export function detectErrorName(err: unknown, logs: string[] = [], message = ''): string | undefined {
  const text = [message, ...logs].join('\n')
  const named = /Error Code: (\w+)/.exec(text)
  if (named && ERROR_TEXT[named[1]]) return named[1]
  const hex = /custom program error: 0x([0-9a-fA-F]+)/.exec(text)
  if (hex) {
    const n = BY_CODE.get(parseInt(hex[1], 16))
    if (n) return n
  }
  const custom = /"Custom":(\d+)/.exec(JSON.stringify(err ?? ''))
  if (custom) {
    const n = BY_CODE.get(Number(custom[1]))
    if (n) return n
  }
  for (const name of BY_CODE.values()) if (new RegExp(`\\b${name}\\b`).test(text)) return name
  return undefined
}

export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) return API_TEXT[e.code as ApiErrorCode] ?? e.message
  if (e instanceof FeeError) return e.message // already says what to do
  if (e instanceof TxError && e.codeName) return `${e.codeName}: ${ERROR_TEXT[e.codeName]}`
  const msg = e instanceof Error ? e.message : String(e)
  const logs = e instanceof TxError ? e.logs : (e as { logs?: string[] })?.logs ?? []
  if (/reject|denied|declined|cancel/i.test(msg) && /user|request|transaction|sign/i.test(msg)) return 'Signature request was declined in the wallet.'
  // the fee payer does not exist yet (simulation: "AccountNotFound"; a wallet's preflight: "no record of a prior credit").
  // Not ProgramAccountNotFound (the program is not on this RPC: a setup problem, shown as it is)
  if (/\bAccountNotFound\b|no record of a prior credit/i.test(msg)) return NO_SOL_TEXT
  // the payer cannot pay the fee, would be left below its own rent exemption, or cannot pay a new account's rent (its
  // balance dropped after the top-up check: another tab or transaction spent it)
  if (/\bInsufficientFundsFor(Rent|Fee)\b|insufficient funds for (rent|fee)/i.test(msg)) return LOW_SOL_TEXT
  const name = detectErrorName(undefined, logs, msg)
  if (name) return `${name}: ${ERROR_TEXT[name]}`
  if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(msg)) return 'Could not reach the server. Is it running?'
  // lib/ixs.ts buyWithUsdc: the buyer's wallet has no USDC token account yet
  if (/holds no USDC/i.test(msg)) return `Your wallet has no USDC yet. Get devnet USDC at ${USDC_FAUCET_HOST} (pick Solana Devnet), then pay.`
  if (/0x1\b|insufficient (lamports|funds)/i.test(msg)) return 'Not enough balance for this transaction (SOL for fees or USDC for the amount).'
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg
}
