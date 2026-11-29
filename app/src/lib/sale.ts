/**
 * Tap-to-pay window. The seller arms a sale with a Sell tap (list_for_sale) and picks its window: SALE_WINDOW_SECS for
 * an in-person sale, or DELIVERY_WINDOW_SECS when the item travels to the buyer (paid on handover). The listing keeps
 * its window (Sale.window_secs) and can be paid only until created_ts + window_secs (chain clock); after that the owner
 * reopens it (relist: a fresh Sell tap + cancel_sale + list_for_sale in one transaction).
 *
 * The program is the source of truth: SALE_WINDOW_SECS / DELIVERY_WINDOW_SECS / MPESA_GRACE_SECS are #[constant]s in
 * anchor/programs/halisi/src/lib.rs, published in the IDL. The app reads them from the IDL here; the API reads them
 * from app/api/_lib/program-constants.ts, which `pnpm sync-idl` generates from the same IDL. test/api.test.ts checks
 * that all three agree. UI text uses SALE_WINDOW / DELIVERY_WINDOW (e.g. "10 minutes") instead of spelling the number
 * out.
 *
 * Every timing function takes either a listing ({ createdTs, windowSecs }: its own window) or a bare created_ts
 * (the in-person window), so callers that only have the timestamp keep working.
 */
import idl from '../program/idl/halisi.json'
import { durationLabels } from './format'

/** A numeric #[constant] of the program, as the IDL publishes it. */
function programConstant(name: string): number {
  const c = (idl.constants as { name: string; value: string }[]).find((x) => x.name === name)
  const v = Number(c?.value)
  if (!c || !Number.isSafeInteger(v)) throw new Error(`IDL constant ${name} is missing: run pnpm anchor:build and pnpm sync-idl`)
  return v
}

/** An in-person listing can be paid only within this many seconds of list_for_sale. */
export const SALE_WINDOW_SECS = programConstant('SALE_WINDOW_SECS')
/** A delivery listing (paid on handover) can be paid within this many seconds of list_for_sale. */
export const DELIVERY_WINDOW_SECS = programConstant('DELIVERY_WINDOW_SECS')
/** complete_mpesa_sale may land this long after the window (the STK push was started inside it). */
export const MPESA_GRACE_SECS = programConstant('MPESA_GRACE_SECS')

/** The in-person window in UI words: { long: '10 minutes', short: '10 min', adj: '10-minute' }. */
export const SALE_WINDOW = durationLabels(SALE_WINDOW_SECS)
/** The delivery window in UI words: { long: '24 hours', short: '24 h', adj: '24-hour' }. */
export const DELIVERY_WINDOW = durationLabels(DELIVERY_WINDOW_SECS)

/** The two windows list_for_sale accepts (anything else fails with InvalidWindow). */
export type SaleWindowKind = 'inPerson' | 'delivery'
export const SALE_WINDOWS: Record<SaleWindowKind, { secs: number; words: ReturnType<typeof durationLabels> }> = {
  inPerson: { secs: SALE_WINDOW_SECS, words: SALE_WINDOW },
  delivery: { secs: DELIVERY_WINDOW_SECS, words: DELIVERY_WINDOW },
}

/** What the timing functions need of a listing (a SaleView fits). */
export interface SaleTiming {
  createdTs: number
  /** Sale.window_secs; missing (or not one of the two windows) means the in-person window. */
  windowSecs?: number
}
/** A listing, or a bare created_ts (in-person window). */
export type SaleTimingArg = SaleTiming | number

const timing = (s: SaleTimingArg): { createdTs: number; windowSecs: number } =>
  typeof s === 'number' ? { createdTs: s, windowSecs: SALE_WINDOW_SECS } : { createdTs: s.createdTs, windowSecs: saleWindowSecs(s) }

/** The listing's window in seconds (Sale.window_secs), falling back to the in-person window. */
export function saleWindowSecs(s: SaleTimingArg): number {
  if (typeof s === 'number') return SALE_WINDOW_SECS
  return s.windowSecs === DELIVERY_WINDOW_SECS || s.windowSecs === SALE_WINDOW_SECS ? s.windowSecs : SALE_WINDOW_SECS
}

/** The listing's window in UI words (SALE_WINDOW or DELIVERY_WINDOW). */
export function saleWindowWords(s: SaleTimingArg): ReturnType<typeof durationLabels> {
  return saleWindowSecs(s) === DELIVERY_WINDOW_SECS ? DELIVERY_WINDOW : SALE_WINDOW
}

/** Whether the listing was armed for a delivery (paid on handover within DELIVERY_WINDOW_SECS). */
export const isDeliverySale = (s: SaleTimingArg): boolean => saleWindowSecs(s) === DELIVERY_WINDOW_SECS

/** Unix seconds after which the listing can no longer be paid. */
export function saleDeadline(s: SaleTimingArg): number {
  const t = timing(s)
  return t.createdTs + t.windowSecs
}

/** Whole seconds left in the listing's window, never negative. */
export function saleSecondsLeft(s: SaleTimingArg, nowMs = Date.now()): number {
  return Math.max(0, saleDeadline(s) - Math.floor(nowMs / 1000))
}

/** Same comparison as the program: payable while now <= created_ts + window_secs. */
export function saleOpen(s: SaleTimingArg, nowMs = Date.now()): boolean {
  return Math.floor(nowMs / 1000) <= saleDeadline(s)
}

/**
 * Whole seconds left to complete an M-Pesa sale whose payment started inside the window (the program accepts
 * complete_mpesa_sale until created_ts + window_secs + MPESA_GRACE_SECS), never negative.
 */
export function mpesaGraceSecondsLeft(s: SaleTimingArg, nowMs = Date.now()): number {
  return Math.max(0, saleDeadline(s) + MPESA_GRACE_SECS - Math.floor(nowMs / 1000))
}

/**
 * Seconds the seller should still keep a closed listing as it is (no cancel, no new terms): an M-Pesa payment started
 * inside the window can still complete until the grace ends, and cancelling (or a new price) would make the buyer's
 * complete_mpesa_sale fail after they paid. 0 while the window is open, without a KES price, after the grace, or when
 * M-Pesa is off on the server (`mpesa` false: wallet-only, so no M-Pesa payment exists to wait for).
 */
export function sellerHoldSecs(s: SaleTiming & { priceKes: bigint }, nowMs = Date.now(), mpesa = true): number {
  if (!mpesa || s.priceKes <= 0n || saleOpen(s, nowMs)) return 0
  return mpesaGraceSecondsLeft(s, nowMs)
}

/**
 * The prices "Reopen" lists again: the listing's own, except that wallet-only (`mpesa` false) an in-person listing
 * drops its KES price, which nobody could pay. A delivery listing keeps both: they must match its order's. null: no
 * price a buyer could pay would be left (wallet-only and no USDC price), so the seller sets one in the form instead.
 */
export function reopenPrices(s: SaleTiming & { priceKes: bigint; priceUsdc: bigint }, mpesa: boolean): { priceKes: bigint; priceUsdc: bigint } | null {
  if (mpesa) return s.priceKes > 0n || s.priceUsdc > 0n ? { priceKes: s.priceKes, priceUsdc: s.priceUsdc } : null
  if (s.priceUsdc <= 0n) return null
  return { priceKes: isDeliverySale(s) ? s.priceKes : 0n, priceUsdc: s.priceUsdc }
}

/** Whether `buyer` may pay this listing: it has no reserved buyer, or `buyer` is it (the program's rule). */
export function buyerAllowed(s: { reservedBuyer: { toBase58(): string } | null }, buyer: { toBase58(): string } | null | undefined): boolean {
  if (!s.reservedBuyer) return true
  return !!buyer && s.reservedBuyer.toBase58() === buyer.toBase58()
}
