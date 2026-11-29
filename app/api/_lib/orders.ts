/**
 * Marketplace orders, paid on handover. The chain decides who owns the item; an order only coordinates the people and
 * the courier around the program's two-tap sale:
 *
 *   created         the buyer ordered a listed item (address and phone for the courier)
 *   armed           the seller's Sell tap listed it with the delivery window, reserved for this buyer (read from chain)
 *   courier_booked  a courier was booked (mock, Uber Direct or manual)
 *   picked_up       the courier has the item
 *   at_door         the courier is at the buyer; still the seller's item
 *   paid            the buyer scanned the chip and paid: by default wallet to wallet (buy_with_usdc, seen on chain as
 *                   the item's newest TransferRecord, never taken from a client's word); with PAYMENTS_MPESA=1 also
 *                   M-Pesa (confirmed by the M-Pesa status) -> the courier sees "PAID - hand over" (and the PIN)
 *   completed       ownership moved to the buyer on chain (complete_mpesa_sale / buy_with_usdc)
 *   delivered       the courier handed it over
 *   cancelled       before pickup (either party, or the courier service)
 *   returned        the courier brought it back unpaid: it is still the seller's on chain and can be reported stolen
 *
 * Every change goes through mutate(): a compare-and-set on the order (the orders repository in db/: Postgres when
 * POSTGRES_URL is set, else the store's order:<id>), so two requests cannot both move the same order.
 * Provider and chain state are pulled lazily (sync on every read, at most every ORDER_SYNC_SECS), and pushed by
 * webhooks. Each transition notifies the parties. Orders hold personal data (address, phone): 14-day TTL.
 */
import { randomBytes } from 'node:crypto'
import { PublicKey } from '@solana/web3.js'
import type {
  Account,
  CourierView,
  DeliveryKind,
  DeliveryStatus,
  OrderActor,
  OrderDelivery,
  OrderPayment,
  OrderState,
  OrderView,
  PaymentMethod,
  PayoutRecord,
  Place,
} from '../../shared/api-contract.js'
import { accountByWallet, darajaPhone, e164Kenya, getAccount, requireAccount } from './account.js'
import { pubkeyBytes } from './attestation.js'
import type { AuthUser } from './auth.js'
import { fetchItemAt, fetchTransferRecord, readListing, salePda, xferPda, type ChainItem, type ChainSale } from './chain.js'
import { appUrl, e, mpesaEnabled, requireMpesa, simEnabled } from './config.js'
import { contactFor, type ContactAnswer } from './contact.js'
import { deliveryAdapter, deliveryProvider, payoutProvider } from './integrations/registry.js'
import { notify, type Recipient } from './integrations/messaging/notify.js'
import { payoutKey, PAYOUT_TTL } from './integrations/payments/payout.js'
import type { DeliveryInfo } from './integrations/types.js'
import { firstDelivery } from './integrations/webhook.js'
import { checkStatus } from './mpesa/checkout.js'
import { DELIVERY_WINDOW_SECS, saleOpenAt } from './sale-window.js'
import { repos } from './db/index.js'
import { ORDER_LIST_MAX } from './db/kv.js'
import { getStore } from './store.js'
import { ApiError, cleanText, sha256 } from './util.js'

export { orderKey } from './db/kv.js'

export const ORDER_TTL = 14 * 24 * 3600
const LOCK_TTL = 3 * 24 * 3600
/** An order the seller has not armed within this time no longer holds the item (another buyer may order it). */
export const CREATED_TIMEOUT_MS = 24 * 3600_000
/** One buyer's orders waiting for their sellers at a time: each holds its item, so one account cannot hold them all. */
export const MAX_UNARMED_PER_BUYER = 3
const LIST_MAX = ORDER_LIST_MAX

const ordersRepo = () => repos().orders
const links = () => repos().orders.links
/** A courier link is found by the hash of its token (the order itself holds the token). */
const courierRef = (token: string) => sha256(Buffer.from(token)).toString('hex').slice(0, 40)
const dlvRef = (kind: DeliveryKind, ref: string) => `${kind}:${ref}`

/** Allowed moves. Anything else is 409 ORDER_STATE. */
export const NEXT: Record<OrderState, readonly OrderState[]> = {
  created: ['armed', 'cancelled'],
  armed: ['courier_booked', 'paid', 'cancelled'],
  courier_booked: ['picked_up', 'at_door', 'paid', 'cancelled', 'returned'],
  picked_up: ['at_door', 'paid', 'returned'],
  at_door: ['paid', 'returned'],
  paid: ['completed'],
  completed: ['delivered'],
  delivered: [],
  cancelled: [],
  returned: [],
}
const TERMINAL: readonly OrderState[] = ['delivered', 'cancelled', 'returned']
const PAYABLE: readonly OrderState[] = ['armed', 'courier_booked', 'picked_up', 'at_door']
const CANCELLABLE: readonly OrderState[] = ['created', 'armed', 'courier_booked']

/** What the store keeps. Secrets (pin, courierToken, user ids) never reach a view unless allowed. */
export interface Order {
  id: string
  state: OrderState
  item: string
  sale: string
  itemName: string
  seller: string
  buyer: string
  buyerUserId: string
  sellerUserId?: string
  buyerName?: string
  sellerName?: string
  priceKes: number
  priceUsdc: string
  dropoff: Place
  pickup?: Place
  delivery?: OrderDelivery
  payment?: OrderPayment
  payout?: PayoutRecord
  armed?: { createdTs: number; windowSecs: number; payBy: number }
  pin?: string
  courierToken?: string
  reason?: string
  createdAt: number
  updatedAt: number
  history: OrderView['history']
}

export const canMove = (from: OrderState, to: OrderState): boolean => NEXT[from].includes(to)

/** Apply a move to `o` in place (409 ORDER_STATE when not allowed). */
export function move(o: Order, to: OrderState, by: OrderActor, now = Date.now()): Order {
  if (!canMove(o.state, to)) throw new ApiError(409, 'ORDER_STATE', `This order is ${o.state.replace('_', ' ')}: it cannot become ${to.replace('_', ' ')}`)
  o.history = [...o.history, { from: o.state, to, at: now, by }].slice(-40)
  o.state = to
  o.updatedAt = now
  return o
}

// ---- store ----

export async function loadOrder(id: unknown): Promise<Order> {
  if (typeof id !== 'string' || !/^ord_[A-Za-z0-9_-]{8,40}$/.test(id)) throw new ApiError(404, 'NO_ORDER', 'No such order')
  const o = await ordersRepo().get(id)
  if (!o) throw new ApiError(404, 'NO_ORDER', 'No such order')
  return o
}

/**
 * Change an order atomically: `fn` gets a copy and returns the new value (or null: no change). Retried on a
 * concurrent write. After a state change: notifications, lock release, payout.
 */
export async function mutate(id: string, fn: (o: Order) => Order | null | Promise<Order | null>): Promise<Order> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const stored = await ordersRepo().load(id)
    if (!stored) throw new ApiError(404, 'NO_ORDER', 'No such order')
    const cur = stored.value
    const next = await fn(structuredClone(cur))
    if (!next) return cur
    next.updatedAt = Math.max(next.updatedAt, cur.updatedAt)
    if (await ordersRepo().replace(stored, next, ORDER_TTL)) {
      if (next.state !== cur.state) await afterTransition(cur, next)
      return next
    }
  }
  throw new ApiError(409, 'ORDER_STATE', 'The order changed at the same time. Try again.')
}

// ---- input ----

const num = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined)
/** Cleaned text of at most `max` characters, cut by code point (an emoji is never split in half); undefined if empty. */
const text = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined
  const s = cleanText(v)
  if (!s) return undefined
  const cps = Array.from(s)
  return cps.length > max ? cps.slice(0, max).join('').trimEnd() : s
}

/** An https URL of at most 300 characters with no whitespace, control or invisible formatting characters; else undefined. */
export const httpsUrl = (v: unknown): string | undefined => {
  // cleanText turns control and invisible formatting characters into spaces: any change means one was there
  if (typeof v !== 'string' || v.length > 300 || /\s/.test(v) || cleanText(v) !== v) return undefined
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && u.href.length <= 300 ? u.href : undefined
  } catch {
    return undefined
  }
}

/** A pickup / dropoff point; the phone (E.164 Kenyan) falls back to `defaults.phone`. */
export function parsePlace(v: unknown, defaults: { phone?: string; name?: string } = {}): Place {
  const p = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>
  const address = text(p.address, 200)
  if (!address || address.length < 3) throw new ApiError(400, 'BAD_PLACE', 'Enter the address (street, building, area)')
  const lat = num(p.lat, -90, 90)
  const lng = num(p.lng, -180, 180)
  if ((p.lat !== undefined || p.lng !== undefined) && (lat === undefined || lng === undefined)) throw new ApiError(400, 'BAD_PLACE', 'lat and lng must both be valid coordinates')
  const rawPhone = p.phone ?? defaults.phone
  if (rawPhone === undefined || rawPhone === '') throw new ApiError(400, 'BAD_PHONE', 'Enter a phone number for the courier')
  return { address, name: text(p.name, 60) ?? defaults.name, phone: e164Kenya(rawPhone), lat, lng, notes: text(p.notes, 200) }
}

// ---- views ----

const orderLink = (id: string) => `${appUrl()}/#/order?id=${encodeURIComponent(id)}`
export const courierLink = (token: string) => `${appUrl()}/#/courier?t=${encodeURIComponent(token)}`

const handoverOf = (o: Order): OrderView['handover'] =>
  o.state === 'delivered' || (o.state === 'completed' && o.delivery?.status === 'delivered')
    ? 'done'
    : o.state === 'paid' || o.state === 'completed'
      ? 'hand_over'
      : o.state === 'cancelled' || o.state === 'returned'
        ? 'return'
        : 'wait'

export const isPaid = (o: Order): boolean => o.state === 'paid' || o.state === 'completed' || o.state === 'delivered'

/** The order's M-Pesa payment was confirmed by M-Pesa (status paid, with a receipt): TagiFi holds the KES. */
export const mpesaConfirmed = (o: Pick<Order, 'payment'>): boolean => o.payment?.method === 'mpesa' && o.payment.status === 'paid' && !!o.payment.receipt

export function viewOrder(o: Order, role: 'buyer' | 'seller'): OrderView {
  return {
    id: o.id,
    state: o.state,
    role,
    item: o.item,
    sale: o.sale,
    itemName: o.itemName,
    seller: o.seller,
    buyer: o.buyer,
    sellerName: o.sellerName,
    buyerName: o.buyerName,
    priceKes: o.priceKes,
    priceUsdc: o.priceUsdc,
    dropoff: o.dropoff,
    pickup: o.pickup,
    delivery: o.delivery,
    payment: o.payment,
    payout: role === 'seller' ? o.payout : undefined,
    armed: o.armed,
    courierUrl: role === 'seller' && o.courierToken ? courierLink(o.courierToken) : undefined,
    pin: role === 'buyer' && isPaid(o) ? o.pin : undefined,
    handover: handoverOf(o),
    reason: o.reason,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    history: o.history,
  }
}

export function courierView(o: Order): CourierView {
  const h = handoverOf(o)
  const label: CourierView['label'] =
    h === 'hand_over' ? 'PAID - hand over' : h === 'done' ? 'Delivered' : o.state === 'cancelled' ? 'Cancelled' : o.state === 'returned' ? 'Returned' : 'Waiting for payment'
  return {
    state: o.state,
    label,
    paid: isPaid(o),
    itemName: o.itemName,
    pin: isPaid(o) ? o.pin : undefined,
    delivery: o.delivery ? { provider: o.delivery.provider, status: o.delivery.status } : undefined,
    updatedAt: o.updatedAt,
  }
}

/** Which side of the order the caller is (403 NOT_PARTY otherwise). */
export function roleOf(o: Order, user: AuthUser, account: Account | null): 'buyer' | 'seller' {
  if (o.buyerUserId === user.userId) return 'buyer'
  if (account && account.wallet === o.seller) return 'seller'
  if (account && account.wallet === o.buyer) return 'buyer'
  throw new ApiError(403, 'NOT_PARTY', 'This order belongs to someone else')
}

async function asParty(user: AuthUser, id: unknown): Promise<{ o: Order; role: 'buyer' | 'seller'; account: Account | null }> {
  const o = await loadOrder(id)
  const account = await getAccount(user.userId)
  return { o, role: roleOf(o, user, account), account }
}

async function asSeller(user: AuthUser, id: unknown) {
  const p = await asParty(user, id)
  if (p.role !== 'seller') throw new ApiError(403, 'NOT_PARTY', 'Only the seller can do this')
  return p
}

// ---- chain checks ----

/** The listing at the order's sale PDA (503 when there is no chain to ask). */
async function listingOf(o: Pick<Order, 'sale'>): Promise<ChainSale | null> {
  const l = await readListing(new PublicKey(o.sale))
  if (!l) throw new ApiError(503, 'RPC_UNAVAILABLE', 'Orders need the chain (offline mode)')
  return l.sale
}

/**
 * Whether the listing on chain is this order's delivery listing: by the seller, reserved for the buyer, with the
 * delivery window, still open, at the ordered price. Its terms, or the reason it is not.
 */
async function armedListing(o: Order): Promise<{ ok: true; armed: NonNullable<Order['armed']> } | { ok: false; why: string; code: 'NOT_ARMED' | 'PRICE_CHANGED' }> {
  const l = await readListing(new PublicKey(o.sale))
  if (!l) throw new ApiError(503, 'RPC_UNAVAILABLE', 'Orders need the chain (offline mode)')
  const s = l.sale
  if (!s || s.seller !== o.seller) return { ok: false, code: 'NOT_ARMED', why: 'The item is not listed by the seller' }
  if (s.windowSecs !== DELIVERY_WINDOW_SECS || s.reservedBuyer !== o.buyer)
    return { ok: false, code: 'NOT_ARMED', why: 'List it for delivery, reserved for this buyer (Sell tap with the delivery window)' }
  if (!saleOpenAt(s.createdTs, l.nowMs, 0, s.windowSecs)) return { ok: false, code: 'NOT_ARMED', why: 'The delivery listing has expired: list it again' }
  if (Number(s.priceKes) !== o.priceKes || s.priceUsdc.toString() !== o.priceUsdc) return { ok: false, code: 'PRICE_CHANGED', why: 'The listing price differs from the ordered price' }
  return { ok: true, armed: { createdTs: s.createdTs, windowSecs: s.windowSecs, payBy: s.createdTs + s.windowSecs } }
}

// ---- side effects of a transition ----

async function parties(o: Order): Promise<{ buyer: Recipient; seller: Recipient; sellerAccount: Account | null }> {
  const sellerAccount = await accountByWallet(o.seller).catch(() => null)
  return {
    buyer: { to: 'buyer', phone: o.dropoff.phone, userId: o.buyerUserId },
    seller: { to: 'seller', phone: sellerAccount?.phone, userId: sellerAccount?.userId ?? o.sellerUserId },
    sellerAccount,
  }
}

/** USDC base units (6 decimals) as a plain decimal: 5000000 -> "5", 1500000 -> "1.5". */
export const usdcText = (base: string): string => {
  const n = BigInt(/^\d{1,20}$/.test(base) ? base : '0')
  const frac = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${n / 1_000_000n}${frac ? `.${frac}` : ''}`
}

/** The price in messages: USDC for a wallet payment (always while M-Pesa is off), else KES. */
const priceText = (o: Order): string | undefined => {
  const usdc = o.priceUsdc !== '0' && /^\d+$/.test(o.priceUsdc) ? `${usdcText(o.priceUsdc)} USDC` : undefined
  if (!mpesaEnabled()) return usdc
  return o.priceKes > 0 ? `KES ${o.priceKes.toLocaleString('en-KE')}` : usdc
}
/** How the buyer pays, in messages. */
const payText = (): string => (mpesaEnabled() ? 'M-Pesa or USDC' : 'USDC from your wallet')

async function afterTransition(prev: Order, o: Order): Promise<void> {
  if (TERMINAL.includes(o.state)) {
    await links().release('item', o.item, o.id)
    await links().release('sale', o.sale, o.id)
  }
  const { buyer, seller, sellerAccount } = await parties(o)
  // Free text typed by one party (a cancel reason) never goes out in a TagiFi message to the other: only who did it.
  const by = o.history[o.history.length - 1]?.by
  const note = by === 'buyer' || by === 'seller' ? `by the ${by}` : o.reason
  const vars = { item: o.itemName, price: priceText(o), pay: payText(), link: orderLink(o.id), orderId: o.id, note }
  const to = (...r: Recipient[]) => r
  switch (o.state) {
    case 'armed':
      await notify('order_armed', to(buyer), vars)
      break
    case 'courier_booked':
      // Uber's own tracking page; a manual courier's link is typed by the seller, so the order page (which shows it) instead
      await notify('courier_booked', to(buyer, seller), { ...vars, link: (o.delivery?.provider === 'uber' && httpsUrl(o.delivery.trackingUrl)) || vars.link })
      break
    case 'picked_up':
      await notify('picked_up', to(buyer), vars)
      break
    case 'at_door':
      await notify('at_door', to(buyer, seller), vars)
      break
    case 'paid':
      await notify('paid', to(buyer, seller), vars)
      break
    case 'completed':
      // a wallet purchase pays and moves ownership in one transaction: tell the seller it was paid (with the price) too;
      // the buyer's 'paid' text asks them to finish the purchase, which is already done
      if (PAYABLE.includes(prev.state)) await notify('paid', to(seller), vars)
      await notify('completed', to(buyer, seller), vars)
      // only a confirmed M-Pesa payment (receipt) is paid out: TagiFi received the KES
      if (mpesaConfirmed(o)) await payoutFor(o, sellerAccount)
      break
    case 'delivered':
      await notify('delivered', to(buyer, seller), vars)
      break
    case 'cancelled':
      await notify('cancelled', to(buyer, seller), vars)
      break
    case 'returned':
      await notify('returned', to(buyer, seller), vars)
      break
  }
}

/** Pay the seller (M-Pesa B2C) once per order, when payouts are on. Best effort: recorded on the order either way. */
export async function payoutFor(o: Order, sellerAccount: Account | null): Promise<PayoutRecord | null> {
  const provider = payoutProvider()
  if (!provider) return null
  const store = getStore()
  if (!(await store.setNX(`payout-lock:${o.id}`, 1, PAYOUT_TTL))) return store.get<PayoutRecord>(payoutKey(o.id))
  let rec: PayoutRecord
  if (!sellerAccount?.phone) rec = { orderId: o.id, provider: provider.kind, status: 'no_phone', amountKes: o.priceKes, at: Date.now() }
  else {
    try {
      rec = await provider.send({ orderId: o.id, phone: darajaPhone(sellerAccount.phone), amountKes: o.priceKes, remarks: `TagiFi sale ${o.itemName}` })
    } catch (err) {
      rec = { orderId: o.id, provider: provider.kind, status: 'failed', amountKes: o.priceKes, reason: (err as Error)?.message?.slice(0, 120), at: Date.now() }
    }
  }
  if (rec.status === 'failed' || rec.status === 'no_phone') await store.del(`payout-lock:${o.id}`) // an admin may retry
  await store.set(payoutKey(o.id), rec, PAYOUT_TTL)
  await mutate(o.id, (x) => ((x.payout = rec), x)).catch(() => undefined)
  return rec
}

// ---- operations ----

/** POST op=create: the buyer orders a listed item. */
export async function createOrder(user: AuthUser, b: Record<string, unknown>, nowMs = Date.now()): Promise<Order> {
  const account = await requireAccount(user)
  const itemStr = typeof b.item === 'string' ? b.item : ''
  pubkeyBytes(itemStr, 'item')
  const item = new PublicKey(itemStr)
  const chainItem = await fetchItemAt(item)
  if (!chainItem) throw new ApiError(404, 'UNKNOWN_ITEM', 'This item is not registered')
  if (chainItem.stolen) throw new ApiError(409, 'ITEM_STOLEN', 'This item is reported stolen and cannot be sold')
  const sale = salePda(item)
  const s = await listingOf({ sale: sale.toBase58() })
  if (!s || s.seller !== chainItem.owner) throw new ApiError(404, 'NO_SALE', 'This item is not for sale')
  if (account.wallet === s.seller) throw new ApiError(409, 'OWN_ITEM', 'You are the seller of this item')
  if (s.reservedBuyer && s.reservedBuyer !== account.wallet) throw new ApiError(403, 'NOT_RESERVED_BUYER', 'This sale is reserved for another buyer')
  // wallet to wallet only (M-Pesa off): the buyer pays with buy_with_usdc, which needs a USDC price
  if (!mpesaEnabled() && s.priceUsdc === 0n) throw new ApiError(409, 'NO_USDC_PRICE', 'This listing has no USDC price. Ask the seller to list it in USDC.')
  const dropoff = parsePlace(b.dropoff, { phone: account.phone, name: account.displayName })
  if ((await unarmedOrders(user.userId, nowMs)) >= MAX_UNARMED_PER_BUYER)
    throw new ApiError(429, 'RATE_LIMITED', `You have ${MAX_UNARMED_PER_BUYER} orders waiting for their sellers. Wait until a seller arms one, or cancel one.`)

  const id = `ord_${randomBytes(12).toString('base64url')}`
  const lock = item.toBase58()
  if (!(await links().claim('item', lock, id, LOCK_TTL))) {
    const other = await links().get('item', lock)
    let existing = other ? await ordersRepo().get(other) : null
    // an order the seller never armed expires; it no longer holds the item
    if (existing?.state === 'created' && nowMs - existing.createdAt > CREATED_TIMEOUT_MS) existing = await expireUnarmed(existing.id)
    // a lock without its order is a create still in progress (or a crashed one, freed by the lock's TTL)
    if (!existing || !TERMINAL.includes(existing.state))
      throw new ApiError(409, 'ORDER_ACTIVE', existing?.buyerUserId === user.userId ? 'You already ordered this item' : 'Someone else is buying this item right now')
    // take the lock over from the closed order (its transition may already have released it)
    if (!(await links().swap('item', lock, other, id, LOCK_TTL)) && !(await links().claim('item', lock, id, LOCK_TTL)))
      throw new ApiError(409, 'ORDER_ACTIVE', 'Someone else is buying this item right now')
  }
  const sellerAccount = await accountByWallet(s.seller)
  const o: Order = {
    id,
    state: 'created',
    item: item.toBase58(),
    sale: sale.toBase58(),
    itemName: chainItem.name || 'Item',
    seller: s.seller,
    buyer: account.wallet,
    buyerUserId: user.userId,
    sellerUserId: sellerAccount?.userId,
    buyerName: account.displayName,
    sellerName: sellerAccount?.displayName,
    priceKes: Number(s.priceKes),
    priceUsdc: s.priceUsdc.toString(),
    dropoff,
    createdAt: nowMs,
    updatedAt: nowMs,
    history: [{ from: null, to: 'created', at: nowMs, by: 'buyer' }],
  }
  try {
    await ordersRepo().insert(o, ORDER_TTL)
  } catch (err) {
    // the item lock must not outlive a create that stored no order (it would block every buyer for LOCK_TTL): free
    // it unless the order is there after all (an error after the commit)
    const stored = await ordersRepo().get(id).catch(() => null)
    if (!stored) await links().release('item', lock, id).catch(() => undefined)
    throw err
  }
  await links().set('sale', o.sale, id, LOCK_TTL)
  const { seller } = await parties(o)
  await notify('order_created', [seller], { item: o.itemName, price: priceText(o), link: orderLink(id), orderId: id })
  return o
}

/** How many of the buyer's newest orders still wait for their seller (created, not timed out). */
async function unarmedOrders(userId: string, nowMs: number): Promise<number> {
  let n = 0
  for (const o of await ordersRepo().byBuyer(userId, 20)) if (o.state === 'created' && nowMs - o.createdAt <= CREATED_TIMEOUT_MS) n++
  return n
}

/** Cancel an order the seller did not arm within CREATED_TIMEOUT_MS. */
const expireUnarmed = (id: string): Promise<Order> =>
  mutate(id, (x) => (x.state === 'created' && Date.now() - x.createdAt > CREATED_TIMEOUT_MS ? ((x.reason = 'The seller did not arm the sale in time'), move(x, 'cancelled', 'system')) : null))

const syncEveryMs = (): number => {
  const v = Number(e('ORDER_SYNC_SECS') ?? 3)
  return Number.isFinite(v) && v >= 0 ? v * 1000 : 3000
}

/** Apply a provider's delivery status to the order (state moves it implies). */
function applyDelivery(o: Order, d: Pick<DeliveryInfo, 'status' | 'providerStatus' | 'courier' | 'trackingUrl' | 'pin'>, by: OrderActor): Order | null {
  if (!o.delivery) return null
  const before = JSON.stringify([o.delivery, o.pin, o.state])
  o.delivery = { ...o.delivery, status: d.status, providerStatus: d.providerStatus, courier: d.courier ?? o.delivery.courier, trackingUrl: d.trackingUrl ?? o.delivery.trackingUrl, updatedAt: Date.now() }
  if (d.pin && !o.pin) o.pin = d.pin
  const st = d.status
  if (st === 'picked_up' && o.state === 'courier_booked') move(o, 'picked_up', by)
  else if (st === 'at_door' && (o.state === 'courier_booked' || o.state === 'picked_up')) move(o, 'at_door', by)
  else if (st === 'delivered' && o.state === 'completed') move(o, 'delivered', by)
  else if (st === 'cancelled' && o.state === 'courier_booked') {
    o.reason = 'The courier service cancelled the delivery'
    move(o, 'cancelled', by)
  } else if (st === 'returned' && ['courier_booked', 'picked_up', 'at_door'].includes(o.state)) {
    o.reason = 'Returned to the seller unpaid'
    move(o, 'returned', by)
  }
  return JSON.stringify([o.delivery, o.pin, o.state]) === before ? null : o
}

/**
 * The chain clock can step back a little between blocks: a purchase stamped this much before its listing still counts.
 * (An older sale from this seller to this buyer cannot be it: the buyer would have owned the item when ordering.)
 */
const CHAIN_CLOCK_SLACK_SECS = 60

/** A purchase on chain that paid an order (chainPurchase). */
export interface ChainPurchase {
  method: PaymentMethod
  /** The TransferRecord PDA (base58). */
  record: string
  /** unix seconds, chain clock */
  ts: number
}

/**
 * The purchase on chain that pays this order, or null. The item is the buyer's and its newest TransferRecord (index
 * transferCount - 1) is a sale from the order's seller to its buyer (the reserved buyer of the delivery listing), made
 * at or after the time that listing was armed (both chain clock), at the order's price: buy_with_usdc at its USDC
 * price, or complete_mpesa_sale at its KES price (which the program only accepts with the payment oracle's
 * attestation). Read from chain, never from what a client says. Ownership that moved any other way (a gift with
 * transfer_item) is not a payment.
 */
export async function chainPurchase(o: Order, it: Pick<ChainItem, 'owner' | 'transferCount'>): Promise<ChainPurchase | null> {
  if (!o.armed || it.owner !== o.buyer || it.transferCount < 2) return null
  const item = new PublicKey(o.item)
  const index = it.transferCount - 1
  const rec = await fetchTransferRecord(item, index)
  if (!rec || rec.item !== o.item || rec.index !== index || rec.from !== o.seller || rec.to !== o.buyer) return null
  if (rec.ts < o.armed.createdTs - CHAIN_CLOCK_SLACK_SECS) return null
  const record = xferPda(item, index).toBase58()
  if (rec.kind === 'SaleUsdc' && rec.priceUsdc.toString() === o.priceUsdc) return { method: 'usdc', record, ts: rec.ts }
  if (rec.kind === 'SaleMpesa' && rec.priceKes === BigInt(o.priceKes)) return { method: 'mpesa', record, ts: rec.ts }
  return null
}

/** chainPurchase for an order that still waits for its payment (null otherwise: nothing to prove). */
const purchaseFor = async (o: Order, it: Pick<ChainItem, 'owner' | 'transferCount'>): Promise<ChainPurchase | null> =>
  PAYABLE.includes(o.state) ? chainPurchase(o, it) : null

/**
 * Move an order on once the chain shows the buyer as owner: paid first (if the payment was not seen yet), then
 * completed. Unpaid while ownership moved, it turns paid only with proof: a confirmed M-Pesa payment (callers settle a
 * pending checkout first, settleMpesa) or `purchase`, the sale on chain (chainPurchase). Without either (a gift, or a
 * record that does not match the order) it stays unpaid: the courier keeps "Waiting for payment".
 */
function applyOwnership(o: Order, owner: string, by: OrderActor, purchase: ChainPurchase | null): Order | null {
  if (owner !== o.buyer) return null
  const before = o.state
  if (PAYABLE.includes(o.state)) {
    const at = Date.now()
    if (mpesaConfirmed(o)) o.payment = { ...o.payment!, record: purchase?.record ?? o.payment!.record, at }
    else if (purchase) o.payment = { method: purchase.method, status: 'paid', record: purchase.record, at }
    else return null
    move(o, 'paid', by)
  }
  if (o.state === 'paid') move(o, 'completed', by)
  if (o.state === 'completed' && o.delivery?.status === 'delivered') move(o, 'delivered', by)
  return o.state === before ? null : o
}

/**
 * Pull the courier's, the payment's and the chain's state into the order (at most every ORDER_SYNC_SECS per order,
 * unless `force`). Errors from a provider or the RPC leave the order as it was.
 */
export async function syncOrder(o: Order, force = false): Promise<Order> {
  if (TERMINAL.includes(o.state)) return o
  const every = syncEveryMs()
  if (!force && every > 0 && !(await getStore().setNX(`order-sync:${o.id}`, 1, Math.max(1, Math.ceil(every / 1000))))) return o
  let cur = o
  if (cur.state === 'created' && Date.now() - cur.createdAt > CREATED_TIMEOUT_MS) {
    cur = await expireUnarmed(cur.id)
    if (cur.state !== 'created') return cur
  }
  // courier
  if (cur.delivery && !['delivered', 'cancelled', 'returned'].includes(cur.delivery.status)) {
    try {
      const d = await deliveryAdapter(cur.delivery.provider).get(cur.delivery.ref)
      cur = await mutate(cur.id, (x) => applyDelivery(x, d, 'provider'))
    } catch {
      /* provider down: keep */
    }
  }
  // a pending M-Pesa payment
  const m = await settleMpesa(cur)
  cur = m.o
  // the chain: armed, sold elsewhere, ownership moved
  try {
    if (['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed'].includes(cur.state)) {
      const it = await fetchItemAt(new PublicKey(cur.item))
      if (it) {
        if (it.owner === cur.buyer) {
          // with the M-Pesa status unknown (provider down), wait: a confirmed payment must be recorded as M-Pesa
          if (!m.unknown) {
            const p = await purchaseFor(cur, it)
            cur = await mutate(cur.id, (x) => applyOwnership(x, it.owner, 'chain', p))
          }
        } else if (it.owner !== cur.seller && CANCELLABLE.includes(cur.state)) {
          cur = await mutate(cur.id, (x) => (CANCELLABLE.includes(x.state) ? ((x.reason = 'The item was sold to someone else'), move(x, 'cancelled', 'chain')) : null))
        } else if (cur.state === 'created') {
          const a = await armedListing(cur)
          if (a.ok) cur = await mutate(cur.id, (x) => (x.state === 'created' ? ((x.armed = a.armed), move(x, 'armed', 'chain')) : null))
        }
      }
    }
  } catch {
    /* RPC down: keep */
  }
  return cur
}

type MpesaStatusLike = { status: 'pending' | 'paid' | 'failed'; sale: string; buyer: string; amountKes: number; receipt?: string; reason?: string; startedAt?: number }

/** Chain clock (Sale.created_ts) against the server clock (the checkout's start): this much drift is tolerated. */
const CLOCK_SKEW_MS = 10 * 60_000

/**
 * Whether an M-Pesa status is a payment for this order: same sale PDA, buyer and amount, and started for this order's
 * delivery listing (not before it was listed: the sale PDA is the same for every listing of the item, so an older
 * payment, e.g. from an earlier sale of the same item, must not mark a new order PAID).
 */
function mpesaForOrder(o: Order, st: MpesaStatusLike): boolean {
  if (st.sale !== o.sale || st.buyer !== o.buyer || st.amountKes !== o.priceKes) return false
  return !(o.armed && st.startedAt !== undefined && st.startedAt < o.armed.createdTs * 1000 - CLOCK_SKEW_MS)
}

/**
 * Ask M-Pesa about the order's pending checkout and record the answer (paid -> state paid, failed). Before ownership is
 * applied, so a confirmed M-Pesa payment is recorded as M-Pesa and anything else as USDC. `unknown`: the status could
 * not be read just now (provider or store down); an unknown or invalid checkout (4xx) counts as not confirmed.
 */
async function settleMpesa(cur: Order): Promise<{ o: Order; unknown: boolean }> {
  // M-Pesa off: no checkout to ask about (a payment started while it was on can still show on chain: chainPurchase)
  if (!mpesaEnabled()) return { o: cur, unknown: false }
  const p = cur.payment
  if (p?.method !== 'mpesa' || p.status !== 'pending' || !p.checkoutRequestId || !PAYABLE.includes(cur.state)) return { o: cur, unknown: false }
  try {
    const st = await checkStatus(p.checkoutRequestId)
    return { o: await mutate(cur.id, (x) => applyMpesaStatus(x, st, 'system')), unknown: false }
  } catch (err) {
    return { o: cur, unknown: !(err instanceof ApiError && err.status >= 400 && err.status < 500) }
  }
}

/** settleMpesa for an operation that applies ownership now: 503 while the M-Pesa status cannot be read (retry). */
async function settledMpesa(o: Order): Promise<void> {
  if ((await settleMpesa(o)).unknown) throw new ApiError(503, 'MPESA_UNAVAILABLE', 'Could not check the M-Pesa payment just now. The order updates by itself; try again in a moment.')
}

/** Record an M-Pesa status that belongs to this order (paid -> state paid). */
function applyMpesaStatus(o: Order, st: MpesaStatusLike, by: OrderActor): Order | null {
  if (!mpesaForOrder(o, st)) return null
  if (!PAYABLE.includes(o.state)) return null
  const id = o.payment?.checkoutRequestId
  if (st.status === 'paid') {
    o.payment = { method: 'mpesa', status: 'paid', receipt: st.receipt, checkoutRequestId: id, at: Date.now() }
    return move(o, 'paid', by)
  }
  if (st.status === 'failed') {
    o.payment = { method: 'mpesa', status: 'failed', reason: st.reason?.slice(0, 120), checkoutRequestId: id, at: Date.now() }
    return o
  }
  return null
}

export async function getOrder(user: AuthUser, id: unknown): Promise<OrderView> {
  const { o, role } = await asParty(user, id)
  return viewOrder(await syncOrder(o), role)
}

export async function listOrders(user: AuthUser, as: unknown): Promise<OrderView[]> {
  const account = await getAccount(user.userId)
  const found = new Map<string, Order>()
  if (as !== 'seller') for (const o of await ordersRepo().byBuyer(user.userId, LIST_MAX)) if (!found.has(o.id)) found.set(o.id, o)
  if (as !== 'buyer' && account) for (const o of await ordersRepo().bySeller(account.wallet, LIST_MAX)) if (!found.has(o.id)) found.set(o.id, o)
  const out: OrderView[] = []
  for (const o of found.values()) {
    try {
      const role = roleOf(o, user, account)
      if (as === 'buyer' && role !== 'buyer') continue
      if (as === 'seller' && role !== 'seller') continue
      out.push(viewOrder(o, role))
    } catch {
      /* not a party any more (wallet changed) */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/** POST op=arm: the seller says the delivery listing is on chain; verified there. */
export async function armOrder(user: AuthUser, id: unknown): Promise<OrderView> {
  const { o, role } = await asSeller(user, id)
  if (o.state !== 'created') {
    if (o.state === 'armed') return viewOrder(o, role)
    throw new ApiError(409, 'ORDER_STATE', `This order is already ${o.state.replace('_', ' ')}`)
  }
  const a = await armedListing(o)
  if (!a.ok) throw new ApiError(409, a.code, a.why)
  const next = await mutate(o.id, (x) => (x.state === 'created' ? ((x.armed = a.armed), move(x, 'armed', 'seller')) : null))
  return viewOrder(next, role)
}

export async function quoteOrder(user: AuthUser, b: Record<string, unknown>) {
  const { o, account } = await asSeller(user, b.id)
  if (!['created', 'armed'].includes(o.state)) throw new ApiError(409, 'ORDER_STATE', 'A courier is already booked')
  const provider = deliveryProvider(b.provider as DeliveryKind | undefined)
  const pickup = parsePlace(b.pickup, { phone: account?.phone, name: account?.displayName })
  const q = await provider.quote({ pickup, dropoff: o.dropoff, valueKes: o.priceKes })
  return { provider: provider.kind, ...q }
}

/** POST op=book: book the courier for an armed order. */
export async function bookOrder(user: AuthUser, b: Record<string, unknown>): Promise<OrderView> {
  const { o, role, account } = await asSeller(user, b.id)
  if (o.state !== 'armed') throw new ApiError(409, o.state === 'created' ? 'NOT_ARMED' : 'ORDER_STATE', o.state === 'created' ? 'Arm the sale first (Sell tap with the delivery window)' : 'A courier is already booked')
  const kind = b.provider === undefined ? undefined : (['mock', 'uber', 'manual'] as const).find((k) => k === b.provider)
  if (b.provider !== undefined && !kind) throw new ApiError(400, 'BAD_REQUEST', 'provider must be mock, uber or manual')
  const provider = deliveryProvider(kind)
  const pickup = parsePlace(b.pickup, { phone: account?.phone, name: account?.displayName })
  const c = (b.courier && typeof b.courier === 'object' ? b.courier : {}) as Record<string, unknown>
  const courier =
    provider.kind === 'manual'
      ? { service: text(c.service, 40), name: text(c.name, 60), phone: c.phone ? e164Kenya(c.phone) : undefined, vehicle: text(c.vehicle, 40), trackingUrl: httpsUrl(c.trackingUrl) }
      : undefined
  const quoteId = typeof b.quoteId === 'string' ? b.quoteId.slice(0, 100) : undefined
  // one booking per order, even if two requests race
  if (!(await getStore().setNX(`order-book:${o.id}`, 1, 120))) throw new ApiError(409, 'ORDER_STATE', 'A courier is being booked for this order')
  let d: DeliveryInfo
  try {
    d = await provider.create({ orderId: o.id, quoteId, pickup, dropoff: o.dropoff, item: { name: o.itemName, valueKes: o.priceKes }, courier, trackingUrl: orderLink(o.id) })
  } catch (err) {
    await getStore().del(`order-book:${o.id}`)
    throw err
  }
  const token = randomBytes(24).toString('base64url')
  let next: Order
  try {
    await links().set('courier', courierRef(token), o.id, ORDER_TTL)
    await links().set('dlv', dlvRef(provider.kind, d.ref), o.id, ORDER_TTL)
    next = await mutate(o.id, (x) => {
      if (x.state !== 'armed') return null
      x.pickup = pickup
      x.delivery = { provider: provider.kind, ref: d.ref, status: d.status, providerStatus: d.providerStatus, trackingUrl: d.trackingUrl, courier: d.courier, updatedAt: Date.now() }
      x.pin = d.pin
      x.courierToken = token
      return move(x, 'courier_booked', 'seller')
    })
  } catch (err) {
    // undefined: the order could not be read, so whether the booking was saved is unknown (leave it all as it is)
    const stored = await ordersRepo().get(o.id).catch(() => undefined)
    if (stored?.delivery?.ref === d.ref) {
      // saved; only what follows the state change failed (a notification)
      console.warn(`orders: after booking ${o.id}: ${err instanceof ApiError ? err.code : 'error'}`)
      return viewOrder(stored, role)
    }
    if (stored !== undefined) {
      // nothing records this delivery: cancel it at the provider and free the booking, so a retry books only one
      await deliveryAdapter(provider.kind).cancel(d.ref, 'booking failed').catch(() => undefined)
      await links().release('courier', courierRef(token), o.id).catch(() => undefined)
      await links().release('dlv', dlvRef(provider.kind, d.ref), o.id).catch(() => undefined)
      await getStore().del(`order-book:${o.id}`).catch(() => undefined)
    }
    throw err
  }
  if (next.state !== 'courier_booked') {
    await deliveryAdapter(provider.kind).cancel(d.ref, 'order changed').catch(() => undefined)
    throw new ApiError(409, 'ORDER_STATE', 'The order changed while the courier was booked')
  }
  return viewOrder(next, role)
}

export async function cancelOrder(user: AuthUser, b: Record<string, unknown>): Promise<OrderView> {
  const { o, role } = await asParty(user, b.id)
  if (!CANCELLABLE.includes(o.state)) throw new ApiError(409, 'ORDER_STATE', o.state === 'picked_up' || o.state === 'at_door' ? 'The courier has the item: it can only be returned' : `This order is ${o.state}`)
  if (o.delivery) await deliveryAdapter(o.delivery.provider).cancel(o.delivery.ref, 'cancelled in TagiFi').catch(() => undefined)
  const reason = text(b.reason, 120) ?? `Cancelled by the ${role}`
  const next = await mutate(o.id, (x) => (CANCELLABLE.includes(x.state) ? ((x.reason = reason), move(x, 'cancelled', role)) : null))
  if (next.state !== 'cancelled') throw new ApiError(409, 'ORDER_STATE', `This order is ${next.state}`)
  return viewOrder(next, role)
}

/**
 * POST op=paid: the buyer says they paid; never taken on trust. 'usdc' (the default): the purchase must be on chain
 * (chainPurchase), else 409 NOT_PAID. 'mpesa' (PAYMENTS_MPESA=1 only): the checkout's M-Pesa status.
 */
export async function markPaid(user: AuthUser, b: Record<string, unknown>): Promise<OrderView> {
  const { o, role } = await asParty(user, b.id)
  const method = (b.method ?? 'usdc') as PaymentMethod
  if (method !== 'mpesa' && method !== 'usdc') throw new ApiError(400, 'BAD_REQUEST', 'method must be usdc or mpesa')
  if (method === 'mpesa') requireMpesa()
  if (isPaid(o)) return viewOrder(await syncOrder(o, true), role)
  if (!PAYABLE.includes(o.state)) throw new ApiError(409, o.state === 'created' ? 'NOT_ARMED' : 'ORDER_STATE', o.state === 'created' ? 'The seller has not armed the sale yet' : `This order is ${o.state}`)
  if (method === 'usdc') {
    const it = await fetchItemAt(new PublicKey(o.item))
    if (!it || it.owner !== o.buyer) throw new ApiError(409, 'NOT_PAID', 'The USDC purchase is not on chain yet')
    await settledMpesa(o)
    const p = await chainPurchase(o, it)
    const next = await mutate(o.id, (x) => applyOwnership(x, it.owner, role, p))
    if (!isPaid(next)) throw new ApiError(409, 'NOT_PAID', 'The chain shows no USDC purchase of this listing by the buyer')
    return viewOrder(next, role)
  }
  const id = typeof b.checkoutRequestId === 'string' && b.checkoutRequestId.length <= 512 ? b.checkoutRequestId : o.payment?.checkoutRequestId
  if (!id) throw new ApiError(400, 'NO_ID', 'checkoutRequestId required')
  const st = await checkStatus(id)
  if (!mpesaForOrder(o, st)) throw new ApiError(409, 'PAYMENT_MISMATCH', 'This payment is for another sale, buyer or amount, or an earlier listing')
  const next = await mutate(o.id, (x) => {
    if (!PAYABLE.includes(x.state)) return null
    x.payment = { method: 'mpesa', status: 'pending', checkoutRequestId: id, at: Date.now() }
    return applyMpesaStatus(x, st, role) ?? x
  })
  return viewOrder(next, role)
}

/** POST op=complete: ownership moved on chain (after complete_mpesa_sale). */
export async function completeOrder(user: AuthUser, id: unknown): Promise<OrderView> {
  const { o, role } = await asParty(user, id)
  if (o.state === 'completed' || o.state === 'delivered') return viewOrder(o, role)
  const it = await fetchItemAt(new PublicKey(o.item))
  if (!it || it.owner !== o.buyer) throw new ApiError(409, 'NOT_TRANSFERRED', 'The item is not the buyer\'s on chain yet. Complete the purchase first.')
  await settledMpesa(o)
  const p = await purchaseFor(o, it)
  const next = await mutate(o.id, (x) => applyOwnership(x, it.owner, role, p))
  if (PAYABLE.includes(next.state)) throw new ApiError(409, 'NOT_PAID', 'The item moved to the buyer without a purchase of this listing on chain')
  if (next.state !== 'completed' && next.state !== 'delivered') throw new ApiError(409, 'ORDER_STATE', `This order is ${next.state}`)
  return viewOrder(next, role)
}

/** POST op=returned: the seller has the unpaid item back (or the courier is bringing it back). */
export async function returnOrder(user: AuthUser, id: unknown): Promise<OrderView> {
  const { o, role } = await asSeller(user, id)
  if (!['courier_booked', 'picked_up', 'at_door'].includes(o.state)) throw new ApiError(409, 'ORDER_STATE', isPaid(o) ? 'This order is paid: it cannot be returned' : `This order is ${o.state}`)
  if (o.delivery) {
    const a = deliveryAdapter(o.delivery.provider)
    await (a.setStatus ? a.setStatus(o.delivery.ref, 'returned') : a.cancel(o.delivery.ref, 'returned')).catch(() => undefined)
  }
  const next = await mutate(o.id, (x) => {
    if (!['courier_booked', 'picked_up', 'at_door'].includes(x.state)) return null
    x.reason = 'Returned to the seller unpaid'
    if (x.delivery) x.delivery = { ...x.delivery, status: 'returned', updatedAt: Date.now() }
    return move(x, 'returned', 'seller')
  })
  if (next.state !== 'returned') throw new ApiError(409, 'ORDER_STATE', `This order is ${next.state}`)
  return viewOrder(next, role)
}

const MANUAL_STATUSES: readonly DeliveryStatus[] = ['picked_up', 'at_door', 'delivered', 'returned']

/** A hand-set delivery status (manual courier; in the simulator the mock too). */
async function setDeliveryStatus(o: Order, status: unknown, by: OrderActor): Promise<Order> {
  if (!o.delivery) throw new ApiError(409, 'ORDER_STATE', 'No courier is booked')
  if (!MANUAL_STATUSES.includes(status as DeliveryStatus)) throw new ApiError(400, 'BAD_REQUEST', 'status must be picked_up, at_door, delivered or returned')
  const st = status as DeliveryStatus
  if (o.delivery.provider === 'uber') throw new ApiError(409, 'ORDER_STATE', 'Uber Direct reports this delivery\'s status itself')
  if (o.delivery.provider === 'mock' && !simEnabled()) throw new ApiError(403, 'SIM_DISABLED', 'Simulator is disabled')
  if (st === 'delivered' && !isPaid(o)) throw new ApiError(409, 'NOT_PAID', 'Not paid yet: do not hand the item over')
  if (st === 'returned' && isPaid(o)) throw new ApiError(409, 'ORDER_STATE', 'This order is paid: hand the item over')
  const a = deliveryAdapter(o.delivery.provider)
  const d = await a.setStatus!(o.delivery.ref, st)
  return mutate(o.id, (x) => applyDelivery(x, d, by))
}

export async function courierStatusBySeller(user: AuthUser, b: Record<string, unknown>): Promise<OrderView> {
  const { o, role } = await asSeller(user, b.id)
  return viewOrder(await setDeliveryStatus(o, b.status, 'seller'), role)
}

/** The order behind a courier token (403 BAD_COURIER_TOKEN otherwise). */
export async function orderByCourierToken(token: string | undefined): Promise<Order> {
  if (!token || token.length < 20 || token.length > 64 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new ApiError(403, 'BAD_COURIER_TOKEN', 'This courier link is not valid')
  const id = await links().get('courier', courierRef(token))
  const o = id ? await ordersRepo().get(id) : null
  if (!o || o.courierToken !== token) throw new ApiError(403, 'BAD_COURIER_TOKEN', 'This courier link is not valid')
  return o
}

export async function courierLookup(token: string | undefined): Promise<CourierView> {
  return courierView(await syncOrder(await orderByCourierToken(token)))
}

export async function courierStatusByToken(token: string | undefined, b: Record<string, unknown>): Promise<CourierView> {
  return courierView(await setDeliveryStatus(await orderByCourierToken(token), b.status, 'courier'))
}

/** POST op=handover (courier): only once paid; mock checks the dropoff PIN, manual just records it. */
export async function courierHandover(token: string | undefined, b: Record<string, unknown>): Promise<CourierView> {
  let o = await syncOrder(await orderByCourierToken(token), true)
  if (!isPaid(o)) throw new ApiError(409, 'NOT_PAID', 'Not paid yet: do not hand the item over')
  if (!o.delivery) throw new ApiError(409, 'ORDER_STATE', 'No courier is booked')
  const a = deliveryAdapter(o.delivery.provider)
  if (!a.complete) throw new ApiError(409, 'ORDER_STATE', 'Enter the dropoff PIN in the courier app (Uber) to finish')
  const d = await a.complete(o.delivery.ref, typeof b.pin === 'string' ? b.pin : undefined)
  o = await mutate(o.id, (x) => applyDelivery(x, d, 'courier'))
  return courierView(await syncOrder(o, true))
}

/** POST op=advance (simulator): the mock courier's next step now. */
export async function advanceOrder(user: AuthUser, id: unknown): Promise<OrderView> {
  if (!simEnabled()) throw new ApiError(403, 'SIM_DISABLED', 'Simulator is disabled')
  const { o, role } = await asParty(user, id)
  if (o.delivery?.provider !== 'mock') throw new ApiError(409, 'ORDER_STATE', 'Only a simulated courier can be fast-forwarded')
  const d = await deliveryAdapter('mock').advance!(o.delivery.ref)
  return viewOrder(await mutate(o.id, (x) => applyDelivery(x, d, 'provider')), role)
}

/** POST op=webhook&src=uber|mock: a signed delivery status event. */
export async function deliveryWebhook(src: unknown, raw: Buffer, headers: Record<string, string | string[] | undefined>): Promise<{ applied: boolean }> {
  const kind = src === 'uber' || src === 'mock' ? src : null
  if (!kind) throw new ApiError(404, 'NOT_FOUND', 'Unknown webhook source')
  const a = deliveryAdapter(kind)
  if (!a.verifyWebhook(raw, headers)) throw new ApiError(401, 'WEBHOOK_SIGNATURE', 'Bad webhook signature')
  const ev = a.parseWebhook(raw)
  if (!ev) return { applied: false }
  if (!(await firstDelivery(`dlv-${kind}`, ev.eventId))) return { applied: false }
  const id = await links().get('dlv', dlvRef(kind, ev.ref))
  if (!id) return { applied: false }
  await mutate(id, (x) => (x.delivery?.ref === ev.ref ? applyDelivery(x, { ...ev, trackingUrl: undefined, pin: undefined }, 'provider') : null))
  return { applied: true }
}

/**
 * An STK push started for (sale, buyer): attach its checkout to the active order of that item, so the order (and the
 * courier's view) turns PAID as soon as M-Pesa confirms. Best effort.
 */
export async function attachCheckout(sale: string, buyer: string, checkoutRequestId: string): Promise<void> {
  const id = await links().get('sale', sale)
  if (!id) return
  await mutate(id, (x) => {
    if (x.buyer !== buyer || !PAYABLE.includes(x.state) || x.payment?.status === 'paid') return null
    x.payment = { method: 'mpesa', status: 'pending', checkoutRequestId, at: Date.now() }
    return x
  })
}

/**
 * GET op=contact: a WhatsApp link to the other side of the order (contact.ts). The buyer gets the seller, the seller
 * the buyer, the courier (token) the buyer or, `withWho` 'seller', the seller. Only for parties of the order; nothing
 * for a cancelled order or a person who did not turn on whatsappOptIn (the same answer in both cases).
 */
export async function orderContact(caller: { user: AuthUser } | { courierToken: string | undefined }, id: unknown, withWho: unknown): Promise<ContactAnswer> {
  let o: Order
  let target: 'buyer' | 'seller'
  let as: 'buyer' | 'seller' | 'courier'
  if ('user' in caller) {
    const p = await asParty(caller.user, id)
    o = p.o
    as = p.role
    target = p.role === 'buyer' ? 'seller' : 'buyer'
  } else {
    o = await orderByCourierToken(caller.courierToken)
    as = 'courier'
    target = withWho === 'seller' ? 'seller' : 'buyer'
  }
  if (withWho !== undefined && withWho !== 'buyer' && withWho !== 'seller') throw new ApiError(400, 'BAD_REQUEST', 'with must be buyer or seller')
  if (o.state === 'cancelled') return { available: false }
  const account = target === 'seller' ? await accountByWallet(o.seller) : await getAccount(o.buyerUserId)
  const item = cleanText(o.itemName).slice(0, 60) || 'the item'
  const link = orderLink(o.id)
  return contactFor(account, target, (name) =>
    as === 'courier'
      ? `Hi ${name}, I'm the courier for your TagiFi order (${item}).`
      : `Hi ${name}, I'm writing about ${as === 'buyer' ? 'my' : 'your'} TagiFi order for ${item}: ${link}`,
  )
}
