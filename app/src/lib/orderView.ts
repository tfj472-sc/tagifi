import type { DeliveryKind, OrderState, OrderView } from '../../shared/api-contract'
import { fmtKes, fmtUsdc } from './format'

/**
 * Words and the timeline of a marketplace order (paid on handover, app/api/_lib/orders.ts): pure functions the order
 * page, the order list and the courier page share.
 */

/** Short status for chips and lists. */
export const ORDER_LABEL: Record<OrderState, string> = {
  created: 'Waiting for the seller',
  armed: 'Seller ready',
  courier_booked: 'Courier booked',
  picked_up: 'On the way',
  at_door: 'Courier at the door',
  paid: 'PAID - hand over',
  completed: 'Paid - ownership moved',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned to the seller',
}

export type OrderTone = 'default' | 'info' | 'warning' | 'success' | 'error'
export const ORDER_TONE: Record<OrderState, OrderTone> = {
  created: 'default',
  armed: 'info',
  courier_booked: 'info',
  picked_up: 'info',
  at_door: 'warning',
  paid: 'success',
  completed: 'success',
  delivered: 'success',
  cancelled: 'error',
  returned: 'error',
}

/** The happy path, in order, with what each step means. */
export const ORDER_FLOW: { state: OrderState; label: string }[] = [
  { state: 'created', label: 'Ordered' },
  { state: 'armed', label: 'Seller scanned the chip (sale reserved for the buyer)' },
  { state: 'courier_booked', label: 'Courier booked' },
  { state: 'picked_up', label: 'Courier picked up the item' },
  { state: 'at_door', label: 'Courier at the door' },
  { state: 'paid', label: 'Buyer scanned the chip and paid' },
  { state: 'completed', label: 'Ownership moved to the buyer on Solana' },
  { state: 'delivered', label: 'Handed over' },
]

export type FlowStepState = 'done' | 'active' | 'todo' | 'skipped'

/**
 * Each step of ORDER_FLOW for this order: done (reached; with its time), active (the current state, unless it is the
 * last), skipped (an earlier step the order went past without, e.g. paid before the courier reached the door), todo.
 */
export function orderSteps(o: Pick<OrderView, 'state' | 'history'>): { state: OrderState; label: string; step: FlowStepState; at?: number }[] {
  const reached = new Map<OrderState, number>()
  for (const h of o.history) if (!reached.has(h.to)) reached.set(h.to, h.at)
  const cur = ORDER_FLOW.findIndex((f) => f.state === o.state)
  // a cancelled or returned order: the steps it reached are done, the rest stays todo
  const last = cur >= 0 ? cur : Math.max(-1, ...ORDER_FLOW.map((f, i) => (reached.has(f.state) ? i : -1)))
  return ORDER_FLOW.map((f, i) => {
    const at = reached.get(f.state)
    let step: FlowStepState
    if (cur >= 0 && i === cur) step = f.state === 'delivered' ? 'done' : 'active'
    else if (at !== undefined && i <= last) step = 'done'
    else if (i < last) step = 'skipped'
    else step = 'todo'
    return { ...f, step, at }
  })
}

/** "KES 15,000" (or the USDC price when there is no KES price). */
export const orderPrice = (o: Pick<OrderView, 'priceKes' | 'priceUsdc'>): string =>
  o.priceKes > 0 ? fmtKes(o.priceKes) : `${fmtUsdc(BigInt(o.priceUsdc))} USDC`

/**
 * The order's price as the buyer pays it: orderPrice while M-Pesa is on; wallet-only (the default), the USDC price
 * (the KES one only for an old order without a USDC price).
 */
export const orderPriceFor = (o: Pick<OrderView, 'priceKes' | 'priceUsdc'>, mpesa: boolean): string =>
  mpesa || !(BigInt(o.priceUsdc) > 0n) ? orderPrice(o) : `${fmtUsdc(BigInt(o.priceUsdc))} USDC`

/** The buyer may pay now: the chain listing is armed and the item has not been paid for. */
export const orderPayable = (s: OrderState): boolean => s === 'armed' || s === 'courier_booked' || s === 'picked_up' || s === 'at_door'

/** The courier has the item or is about to: the buyer pays only once the courier is at the door (or says so). */
export const orderEnRoute = (s: OrderState): boolean => s === 'courier_booked' || s === 'picked_up' || s === 'at_door'

export const orderClosed = (s: OrderState): boolean => s === 'delivered' || s === 'cancelled' || s === 'returned'

export const PROVIDER_LABEL: Record<DeliveryKind, string> = {
  mock: 'Simulated courier (demo)',
  uber: 'Uber Direct',
  manual: 'Your own courier (e.g. Bolt Send)',
}

/**
 * The courier link as a link into this app: the API builds it from HALISI_APP_URL, which may be another origin than
 * the page (a local API, a preview deployment). The hash route and token are what matter.
 */
export function courierPath(courierUrl: string): string | null {
  const i = courierUrl.indexOf('#/courier?')
  return i >= 0 ? courierUrl.slice(i) : null
}

/**
 * The buyer's pay box on the order page: whether it shows, and the M-Pesa checkout to pick up again (an STK push the
 * order already knows, pending or confirmed, while ownership has not moved yet). It shows while the buyer pays (the
 * courier is at the door, the buyer said so, or an M-Pesa payment is under way), after a confirmed M-Pesa payment
 * until ownership has moved (complete_mpesa_sale still to send, also after a reload), and once the buyer bought it
 * here ("The item is yours"). The page keeps it in one place, so the order turning PAID never unmounts a payment.
 */
export function buyerPayStep(
  o: Pick<OrderView, 'state' | 'payment'>,
  x: { ownerMoved: boolean; bought: boolean; payNow: boolean },
): { show: boolean; resumeCheckoutId?: string } {
  const p = o.payment
  const mpesaOpen = !x.ownerMoved && p?.method === 'mpesa' && (p.status === 'pending' || p.status === 'paid') ? p.checkoutRequestId : undefined
  const paying = orderPayable(o.state) && (o.state === 'at_door' || x.payNow || !!mpesaOpen)
  const finishing = o.state === 'paid' && !x.ownerMoved
  const show = x.bought || paying || finishing
  return { show, resumeCheckoutId: show ? mpesaOpen : undefined }
}
