/**
 * Tap-to-pay window rules on the API side, in one place: when a Buy tap may be issued (/api/tap) and when an M-Pesa
 * payment may start (/api/mpesa/stk). The program enforces the same window: each listing carries its own
 * `window_secs` (SALE_WINDOW_SECS in person, DELIVERY_WINDOW_SECS for a delivery, chosen by the seller at
 * list_for_sale) and optionally a reserved buyer; the complete_mpesa_sale grace (MPESA_GRACE_SECS) comes on top. The
 * values come from the IDL through the generated program-constants.ts, and app/src/lib/sale.ts reads the same IDL.
 * These checks only refuse early with a clear message (and keep a refused Buy tap unspent); the program is what
 * decides.
 */
import { PublicKey } from '@solana/web3.js'
import { readListing, salePda, type ChainSale } from './chain.js'
import { DELIVERY_WINDOW_SECS, MPESA_GRACE_SECS, SALE_WINDOW_SECS } from './program-constants.js'
import { getStore } from './store.js'
import { ApiError } from './util.js'

export { DELIVERY_WINDOW_SECS, MPESA_GRACE_SECS, SALE_WINDOW_SECS }

/**
 * "10-minute", "24-hour": the adjective app/src/lib/format.ts durationLabels() gives for the same seconds (whole hours,
 * else whole minutes, else seconds), so the API's SALE_EXPIRED message equals the app's text.
 */
export function windowAdj(secs: number): string {
  if (secs > 0 && secs % 3600 === 0) return `${secs / 3600}-hour`
  if (secs > 0 && secs % 60 === 0) return `${secs / 60}-minute`
  return `${secs}-second`
}

/**
 * The listing's own payment window (its `window_secs`). A value the program cannot have written (not one of the two
 * windows) falls back to the in-person window, e.g. a hand-made listing in an offline test.
 */
export const windowOf = (s: Pick<ChainSale, 'windowSecs'> | null | undefined): number =>
  s && (s.windowSecs === SALE_WINDOW_SECS || s.windowSecs === DELIVERY_WINDOW_SECS) ? s.windowSecs : SALE_WINDOW_SECS

/** The program's check: open while now <= created_ts + window_secs (+ grace), in whole seconds. */
export const saleOpenAt = (createdTs: number, nowMs: number, graceSecs = 0, windowSecs = SALE_WINDOW_SECS): boolean =>
  Math.floor(nowMs / 1000) <= createdTs + windowSecs + graceSecs

export const saleExpired = (windowSecs = SALE_WINDOW_SECS): ApiError =>
  new ApiError(409, 'SALE_EXPIRED', `The ${windowAdj(windowSecs)} payment window has closed. Ask the seller to reopen the sale.`)

const noSale = (): ApiError => new ApiError(404, 'NO_SALE', 'This item is not for sale')

/** The program's rule: no reserved buyer, or this one. `buyer` is base58. */
export const buyerAllowed = (s: Pick<ChainSale, 'reservedBuyer'>, buyer: string): boolean =>
  !s.reservedBuyer || s.reservedBuyer === buyer

const notReservedBuyer = (): ApiError =>
  new ApiError(403, 'NOT_RESERVED_BUYER', 'This sale is reserved for another buyer. Connect the wallet the seller reserved it for.')

/**
 * Set when an STK push for (sale, buyer) is accepted inside the payment window; holds the listing's created_ts. It lets
 * that buyer get a fresh Buy tap during MPESA_GRACE_SECS after the window to complete the sale they already paid for.
 */
export const mpesaStartedKey = (sale: string, buyer: string) => `mpesa-start:${sale}:${buyer}`

/**
 * A Buy tap is issued only for a listing this buyer can still pay: the reserved buyer (when the seller reserved the
 * sale), within the listing's window of list_for_sale (the program enforces the same bounds). After the window, a buyer
 * whose M-Pesa payment was started inside it may still tap during MPESA_GRACE_SECS, to complete the sale they paid for.
 * Called before the tap is claimed, so a refusal burns nothing.
 */
export async function assertBuyTapAllowed(itemKey: PublicKey, actor: PublicKey): Promise<void> {
  const sale = salePda(itemKey)
  const listing = await readListing(sale)
  if (!listing) return // offline: no chain to ask
  const s = listing.sale
  if (!s) throw noSale()
  if (!buyerAllowed(s, actor.toBase58())) throw notReservedBuyer()
  const window = windowOf(s)
  if (saleOpenAt(s.createdTs, listing.nowMs, 0, window)) return
  if (saleOpenAt(s.createdTs, listing.nowMs, MPESA_GRACE_SECS, window)) {
    const started = await getStore().get<number>(mpesaStartedKey(sale.toBase58(), actor.toBase58()))
    if (started === s.createdTs) return
  }
  throw saleExpired(window)
}

/**
 * An STK push starts only for a listing inside its window, for its reserved buyer (if any), with a KES price equal to
 * `amountKes`. Returns the listing, or null when there is no chain to ask (offline unit tests: the program still checks
 * buyer, price and window).
 */
export async function assertStkAllowed(sale: PublicKey, amountKes: number, buyer: string): Promise<ChainSale | null> {
  const listing = await readListing(sale)
  if (!listing) return null
  const s = listing.sale
  if (!s) throw noSale()
  if (!buyerAllowed(s, new PublicKey(buyer).toBase58())) throw notReservedBuyer()
  const window = windowOf(s)
  if (!saleOpenAt(s.createdTs, listing.nowMs, 0, window)) throw saleExpired(window)
  if (s.priceKes === 0n) throw new ApiError(400, 'NO_KES_PRICE', 'This listing has no KES price')
  if (s.priceKes !== BigInt(amountKes)) throw new ApiError(400, 'PRICE_MISMATCH', 'Amount does not match the listed KES price')
  return s
}

/** Remember that `buyer` started paying `listing` (see mpesaStartedKey). A no-op offline (no listing). */
export async function recordMpesaStart(sale: string, buyer: string, listing: ChainSale | null): Promise<void> {
  if (!listing) return
  await getStore().set(
    mpesaStartedKey(new PublicKey(sale).toBase58(), new PublicKey(buyer).toBase58()),
    listing.createdTs,
    windowOf(listing) + MPESA_GRACE_SECS,
  )
}
