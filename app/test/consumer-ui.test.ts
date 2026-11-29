// Pure helpers behind the consumer screens: the order timeline (lib/orderView.ts) and the Kenyan phone handling of the
// profile and order forms (lib/profile.ts); and the words people see outside the app (link previews, the install sheet,
// an API error) say TagiFi and wallet-only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { OrderState, OrderView } from '../shared/api-contract'
import { ORDER_FLOW, ORDER_LABEL, buyerPayStep, courierPath, orderClosed, orderEnRoute, orderPayable, orderPrice, orderSteps } from '../src/lib/orderView'
import { isKenyanPhone, kenyanE164, phoneAfterPrefix } from '../src/lib/profile'

const { DELIVERY_WINDOW_SECS, MPESA_GRACE_SECS, SALE_WINDOW_SECS, sellerHoldSecs } = await import('../src/lib/sale.js')

const hist = (...states: OrderState[]): OrderView['history'] => states.map((to, i) => ({ from: i ? states[i - 1] : null, to, at: 1000 + i, by: 'seller' }))
const steps = (state: OrderState, ...visited: OrderState[]) => orderSteps({ state, history: hist(...visited) }).map((s) => s.step)

test('order timeline: reached steps are done, the current one active, steps jumped over skipped', () => {
  assert.deepEqual(steps('created', 'created'), ['active', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'])
  assert.deepEqual(steps('picked_up', 'created', 'armed', 'courier_booked', 'picked_up'), ['done', 'done', 'done', 'active', 'todo', 'todo', 'todo', 'todo'])
  // paid before the courier reached the door: at_door is skipped, not done
  assert.deepEqual(steps('paid', 'created', 'armed', 'courier_booked', 'picked_up', 'paid'), ['done', 'done', 'done', 'done', 'skipped', 'active', 'todo', 'todo'])
  // the last step counts as done, not as "in progress"
  assert.deepEqual(steps('delivered', ...ORDER_FLOW.map((f) => f.state)), Array(8).fill('done'))
  // cancelled after arming: what it reached is done, the rest stays todo
  assert.deepEqual(steps('cancelled', 'created', 'armed', 'cancelled'), ['done', 'done', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo'])
  const withTimes = orderSteps({ state: 'armed', history: hist('created', 'armed') })
  assert.equal(withTimes[0].at, 1000)
  assert.equal(withTimes[1].at, 1001)
  assert.equal(withTimes[2].at, undefined)
})

test('order states: payable while armed and on the way, never after payment; labels for every state', () => {
  for (const s of ['armed', 'courier_booked', 'picked_up', 'at_door'] as OrderState[]) assert.equal(orderPayable(s), true, s)
  for (const s of ['created', 'paid', 'completed', 'delivered', 'cancelled', 'returned'] as OrderState[]) assert.equal(orderPayable(s), false, s)
  assert.equal(orderEnRoute('armed'), false)
  assert.equal(orderEnRoute('at_door'), true)
  assert.equal(orderClosed('returned'), true)
  assert.equal(orderClosed('paid'), false)
  assert.equal(ORDER_LABEL.paid, 'PAID - hand over') // the courier's words
  assert.equal(orderPrice({ priceKes: 18500, priceUsdc: '5000000' }), `KES ${(18500).toLocaleString()}`)
  assert.equal(orderPrice({ priceKes: 0, priceUsdc: '5500000' }), '5.5 USDC')
})

test('courier link: the hash route of the API link, whatever origin the API put in front', () => {
  assert.equal(courierPath('https://tagifi.example/#/courier?t=abc_DEF-123'), '#/courier?t=abc_DEF-123')
  assert.equal(courierPath('http://localhost:5199/#/courier?t=x'), '#/courier?t=x')
  assert.equal(courierPath('https://evil.example/other'), null)
})

test('Kenyan phones: every way people type them becomes +2547/+2541..., anything else is refused', () => {
  for (const v of ['0712345678', '0712 345 678', '712345678', '254712345678', '+254712345678', '+254 712 345 678', '0112345678'])
    assert.equal(isKenyanPhone(v), true, v)
  assert.equal(kenyanE164('0712 345 678'), '+254712345678')
  assert.equal(kenyanE164('712345678'), '+254712345678')
  assert.equal(kenyanE164('0112345678'), '+254112345678')
  for (const v of ['', '12345', '0812345678', '+255712345678', '07123456789']) assert.equal(isKenyanPhone(v), false, v)
  assert.equal(phoneAfterPrefix('+254712345678'), '712345678')
  assert.equal(phoneAfterPrefix(undefined), '')
})

test('order page pay box: shown while paying and after a confirmed M-Pesa payment until ownership moves; resumes the checkout', () => {
  const no = { ownerMoved: false, bought: false, payNow: false }
  const mp = (status: 'pending' | 'paid' | 'failed') => ({ method: 'mpesa' as const, status, checkoutRequestId: 'ck_1', at: 1 })
  // on the way: only once the courier is at the door, or the buyer says so
  assert.deepEqual(buyerPayStep({ state: 'picked_up' }, no), { show: false, resumeCheckoutId: undefined })
  assert.equal(buyerPayStep({ state: 'picked_up' }, { ...no, payNow: true }).show, true)
  assert.equal(buyerPayStep({ state: 'at_door' }, no).show, true)
  // an M-Pesa payment under way (after a reload, payNow is gone): shown, and its checkout picked up again
  assert.deepEqual(buyerPayStep({ state: 'picked_up', payment: mp('pending') }, no), { show: true, resumeCheckoutId: 'ck_1' })
  // the order turned PAID (M-Pesa confirmed) before complete_mpesa_sale: the pay box stays, with the checkout
  assert.deepEqual(buyerPayStep({ state: 'paid', payment: mp('paid') }, no), { show: true, resumeCheckoutId: 'ck_1' })
  // ownership moved: nothing left to pay; "The item is yours" stays only where it was bought
  assert.deepEqual(buyerPayStep({ state: 'paid', payment: mp('paid') }, { ...no, ownerMoved: true }), { show: false, resumeCheckoutId: undefined })
  assert.deepEqual(buyerPayStep({ state: 'completed', payment: mp('paid') }, { ...no, ownerMoved: true, bought: true }), { show: true, resumeCheckoutId: undefined })
  assert.equal(buyerPayStep({ state: 'completed', payment: mp('paid') }, no).show, false)
  // a failed checkout is not resumed (the buyer may pay again, or with the wallet)
  assert.deepEqual(buyerPayStep({ state: 'at_door', payment: mp('failed') }, no), { show: true, resumeCheckoutId: undefined })
  // nothing to pay before the seller armed it, or after it closed
  for (const state of ['created', 'cancelled', 'returned', 'delivered'] as OrderState[]) assert.equal(buyerPayStep({ state }, { ...no, payNow: true }).show, false, state)
})

test('seller hold: after the window, no cancel or new terms while a late M-Pesa payment can still complete', () => {
  const t0 = 1_700_000_000
  const at = (s: number) => (t0 + s) * 1000
  const inPerson = { createdTs: t0, windowSecs: SALE_WINDOW_SECS, priceKes: 650n }
  assert.equal(sellerHoldSecs(inPerson, at(10)), 0, 'window open: the normal pending screen')
  assert.equal(sellerHoldSecs(inPerson, at(SALE_WINDOW_SECS + 1)), MPESA_GRACE_SECS - 1)
  assert.equal(sellerHoldSecs(inPerson, at(SALE_WINDOW_SECS + MPESA_GRACE_SECS + 1)), 0, 'after the grace: reopen or cancel')
  assert.equal(sellerHoldSecs({ ...inPerson, priceKes: 0n }, at(SALE_WINDOW_SECS + 1)), 0, 'USDC only: no M-Pesa grace')
  const delivery = { createdTs: t0, windowSecs: DELIVERY_WINDOW_SECS, priceKes: 650n }
  assert.equal(sellerHoldSecs(delivery, at(SALE_WINDOW_SECS + 1)), 0)
  assert.equal(sellerHoldSecs(delivery, at(DELIVERY_WINDOW_SECS + 60)), MPESA_GRACE_SECS - 60)
})

test('outside words: link previews and the install sheet say wallet USDC (no M-Pesa: it is off); a bad chip tap says TagiFi', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  const description = /<meta name="description" content="([^"]+)"/.exec(html)?.[1] ?? ''
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8')) as { name: string; short_name: string; description: string }
  for (const text of [description, manifest.description, manifest.name]) {
    assert.doesNotMatch(text, /M-?Pesa|KES|Halisi/i, text)
  }
  assert.match(description, /USDC/)
  assert.match(manifest.description, /USDC/)
  assert.equal(manifest.short_name, 'TagiFi')
  const { decryptPicc } = await import('../api/_lib/sun.js')
  assert.throws(
    () => decryptPicc({ meta: Buffer.alloc(16), file: Buffer.alloc(16) }, '00'.repeat(16)),
    (e: { code?: string; message: string }) => e.code === 'BAD_PICC' && /TagiFi/.test(e.message) && !/Halisi/.test(e.message),
  )
})
