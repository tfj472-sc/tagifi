// Marketplace orders paid on handover, against a stubbed Solana RPC (accounts made with the real IDL), the in-memory
// store, the simulated courier and mock M-Pesa: the state machine, who may do what, the courier's view (PAID - hand
// over, the PIN only after payment), verification against chain and M-Pesa state, webhooks and notifications.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'
import { callHandler, testPrivy, testWallet } from './_support.js'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'orders-test-app'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
process.env.PRIVY_APP_ID = APP_ID
process.env.ORDER_SYNC_SECS = '0'
process.env.PAYMENTS_MPESA = '1' // these tests cover M-Pesa too; wallet-only (the default) is test/wallet-orders.test.ts
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'DELIVERY_PROVIDER', 'MESSAGING_PROVIDER', 'PAYOUT_PROVIDER', 'UBER_DIRECT_CLIENT_ID', 'HALISI_ENABLE_SIM', 'VERCEL', 'NODE_ENV'])
  delete process.env[k]
const { base58Encode, b64url, hmac256 } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const auth = await import('../api/_lib/auth.js')
const orders = await import('../api/_lib/orders.js')
const { default: ordersHandler } = await import('../api/orders.js')
const { default: mpesaHandler } = await import('../api/mpesa.js')
const { itemPda, salePda, xferPda } = await import('../api/_lib/chain.js')
const { SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { derivedSecret } = await import('../api/_lib/keys.js')
const { signMockWebhook } = await import('../api/_lib/integrations/delivery/mock.js')
const { inboxKey } = await import('../api/_lib/integrations/messaging/mock.js')
const { getStore } = await import('../api/_lib/store.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
type Key = InstanceType<typeof PublicKey>

// ---- stubbed RPC ----
const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
const coder = new BorshAccountsCoder(idl as never)
const accounts = new Map<string, Buffer>()
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const req = JSON.parse(String(init.body)) as { method: string; params: [string] }
  let result: unknown
  if (req.method === 'getSlot') result = 1_000_000
  else if (req.method === 'getAccountInfo') {
    const data = accounts.get(req.params[0])
    result = { context: { slot: 1 }, value: data ? { data: [data.toString('base64'), 'base64'], owner: PROGRAM_ID, lamports: 1, executable: false } : null }
  } else throw new Error(`unexpected RPC ${req.method}`)
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const privy = testPrivy(APP_ID)
auth.setJwksSource(privy.jwks)
const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)
const now = () => Math.floor(Date.now() / 1000)

/** A user with a TagiFi profile and a wallet. */
async function person(name: string, phone: string) {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  const { registerAccount } = await import('../api/_lib/account.js')
  await registerAccount(user, { displayName: name, phone, roles: ['buyer', 'seller'], wallet: w.address, consent: true })
  return { ...w, user, key: new PublicKey(w.address), token: privy.token(user.userId) }
}

async function setItem(item: Key, o: { owner: Key; stolen?: boolean; name?: string; transferCount?: number }) {
  accounts.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(item.toBuffer()), issuer: PublicKey.unique(), owner: o.owner, status: o.stolen ? { Stolen: {} } : { Active: {} }, name: o.name ?? 'Boda boda',
      category: 'motorbike', serial_hash: Array(32).fill(0), last_counter: 3, transfer_count: o.transferCount ?? 1, registered_ts: new BN(1), stolen_ts: new BN(0),
      stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
}
async function setSale(item: Key, o: { seller: Key; priceKes?: number; priceUsdc?: number; createdTs?: number; windowSecs?: number; reserved?: Key }) {
  accounts.set(
    salePda(item).toBase58(),
    await coder.encode('Sale', {
      item, seller: o.seller, price_usdc: new BN(o.priceUsdc ?? 5_000_000), price_kes: new BN(o.priceKes ?? 650), created_ts: new BN(o.createdTs ?? now()), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}
const unlist = (item: Key) => accounts.delete(salePda(item).toBase58())
/** buy_with_usdc on the stubbed chain: the buyer owns the item, its newest TransferRecord is the USDC sale, the listing is closed. */
async function buyWithUsdcOnChain(item: Key, seller: Key, buyer: Key, priceUsdc = 5_000_000) {
  await setItem(item, { owner: buyer, transferCount: 2 })
  accounts.set(
    xferPda(item, 1).toBase58(),
    await coder.encode('TransferRecord', {
      item, index: 1, from: seller, to: buyer, kind: { SaleUsdc: {} }, price_usdc: new BN(priceUsdc), price_kes: new BN(0), ts: new BN(now()), slot: new BN(1), bump: 253,
    }),
  )
  unlist(item)
}

/** A registered item owned by `seller`, listed in person (the shop listing a buyer orders from). */
async function listedItem(seller: Key, name = 'Boda boda') {
  const item = itemPda(nacl.randomBytes(32))
  await setItem(item, { owner: seller, name })
  await setSale(item, { seller })
  return item
}
/** The seller's Sell tap + list_for_sale for delivery, reserved for the buyer (the program's two-tap sale). */
const armOnChain = (item: Key, seller: Key, buyer: Key, o: { priceKes?: number } = {}) => setSale(item, { seller, reserved: buyer, windowSecs: DELIVERY_WINDOW_SECS, priceKes: o.priceKes })

/** A mock M-Pesa checkout id that is already paid (the mock's id format, signed with the server's derived key). */
function paidMockCheckout(sale: string, buyer: string, amountKes: number, startedMsAgo = 60_000) {
  const payload = b64url(Buffer.from(JSON.stringify({ s: sale, b: buyer, a: amountKes, t: Date.now() - startedMsAgo })))
  const mac = b64url(hmac256(derivedSecret('paymentOracle', 'HALISI-MOCK-MPESA'), Buffer.from(payload)).subarray(0, 16))
  return `mock.${payload}.${mac}`
}

const dropoff = { address: 'Yaya Centre, Argwings Kodhek Rd, Kilimani', lat: -1.2925, lng: 36.7871, notes: 'Gate B' }
const pickup = { address: 'Sarit Centre, Westlands' }
const api = (op: string, o: { token?: string; body?: unknown; query?: string; courier?: string } = {}) =>
  callHandler(ordersHandler, {
    url: `/api/orders?op=${op}${o.query ?? ''}`,
    method: o.body !== undefined ? 'POST' : 'GET',
    body: o.body,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.courier ? { 'x-courier-token': o.courier } : {}) },
  })

test('the transition table: only the documented moves; terminal states stay terminal', () => {
  const S = ['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed', 'delivered', 'cancelled', 'returned'] as const
  const allowed = new Set([
    'created>armed', 'created>cancelled', 'armed>courier_booked', 'armed>paid', 'armed>cancelled', 'courier_booked>picked_up', 'courier_booked>at_door',
    'courier_booked>paid', 'courier_booked>cancelled', 'courier_booked>returned', 'picked_up>at_door', 'picked_up>paid', 'picked_up>returned',
    'at_door>paid', 'at_door>returned', 'paid>completed', 'completed>delivered',
  ])
  for (const a of S) for (const b of S) assert.equal(orders.canMove(a, b), allowed.has(`${a}>${b}`), `${a} -> ${b}`)
  const o = { state: 'created', history: [], updatedAt: 0 } as unknown as Parameters<typeof orders.move>[0]
  assert.throws(() => orders.move(o, 'paid', 'buyer'), code('ORDER_STATE', 409), 'an unarmed order cannot be paid')
  orders.move(o, 'armed', 'chain')
  assert.equal(o.state, 'armed')
  assert.deepEqual(o.history.map((h) => [h.from, h.to, h.by]), [['created', 'armed', 'chain']])
})

test('create: needs a login and a profile; a listed, active item; not your own; one active order per item', async () => {
  const seller = await person('Seller', '0711000001')
  const buyer = await person('Buyer', '0711000002')
  const item = await listedItem(seller.key)
  assert.equal((await api('create', { body: { item: item.toBase58(), dropoff } })).json.code, 'AUTH_REQUIRED')
  assert.equal((await api('create', { token: privy.token('did:privy:noprofile'), body: { item: item.toBase58(), dropoff } })).json.code, 'NO_ACCOUNT')
  assert.equal((await api('create', { token: buyer.token, body: { item: 'not-a-key', dropoff } })).json.code, 'BAD_PUBKEY')
  assert.equal((await api('create', { token: buyer.token, body: { item: itemPda(nacl.randomBytes(32)).toBase58(), dropoff } })).json.code, 'UNKNOWN_ITEM')
  const stolen = await listedItem(seller.key)
  await setItem(stolen, { owner: seller.key, stolen: true })
  assert.equal((await api('create', { token: buyer.token, body: { item: stolen.toBase58(), dropoff } })).json.code, 'ITEM_STOLEN')
  const unlisted = await listedItem(seller.key)
  unlist(unlisted)
  assert.equal((await api('create', { token: buyer.token, body: { item: unlisted.toBase58(), dropoff } })).json.code, 'NO_SALE')
  assert.equal((await api('create', { token: seller.token, body: { item: item.toBase58(), dropoff } })).json.code, 'OWN_ITEM')
  assert.equal((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff: { address: 'x' } } })).json.code, 'BAD_PLACE')
  assert.equal((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff: { ...dropoff, phone: '12345' } } })).json.code, 'BAD_PHONE')

  const r = await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const o = r.json.order as { id: string; state: string; role: string; priceKes: number; priceUsdc: string; itemName: string; seller: string; buyer: string; dropoff: { phone: string; name: string }; handover: string }
  assert.deepEqual([o.state, o.role, o.priceKes, o.priceUsdc, o.itemName, o.handover], ['created', 'buyer', 650, '5000000', 'Boda boda', 'wait'])
  assert.deepEqual([o.seller, o.buyer], [seller.address, buyer.address])
  assert.equal(o.dropoff.phone, '+254711000002', 'the account phone by default')
  assert.equal(o.dropoff.name, 'Buyer')
  // one active order per item
  assert.equal((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
  const other = await person('Other', '0711000003')
  assert.equal((await api('create', { token: other.token, body: { item: item.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
  // the seller was told (in-app inbox; the mock outbox too)
  assert.equal((await getStore().lrange<{ event: string }>(inboxKey(seller.user.userId), 5))[0].event, 'order_created')
  // only the parties see it
  assert.equal((await api('get', { token: other.token, query: `&id=${o.id}` })).json.code, 'NOT_PARTY')
  assert.equal((await api('get', { token: buyer.token, query: '&id=ord_nope12345' })).json.code, 'NO_ORDER')
})

test('the full marketplace flow: arm (chain) -> courier -> at the door -> PAID via M-Pesa -> ownership on chain -> PIN hand-over', async () => {
  process.env.PAYOUT_PROVIDER = 'mock'
  try {
    const seller = await person('Wanjiru', '0722000001')
    const buyer = await person('Otieno', '0722000002')
    const item = await listedItem(seller.key, 'Samsung A54')
    const created = (await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string; sale: string }
    const id = created.id

    // arm: the chain must show the delivery listing reserved for this buyer
    assert.equal((await api('arm', { token: buyer.token, body: { id } })).json.code, 'NOT_PARTY', 'only the seller arms')
    assert.equal((await api('arm', { token: seller.token, body: { id } })).json.code, 'NOT_ARMED', 'still the in-person listing')
    assert.equal((await api('book', { token: seller.token, body: { id, pickup } })).json.code, 'NOT_ARMED')
    await armOnChain(item, seller.key, buyer.key, { priceKes: 700 })
    assert.equal((await api('arm', { token: seller.token, body: { id } })).json.code, 'PRICE_CHANGED')
    await armOnChain(item, seller.key, buyer.key)
    const armed = await api('arm', { token: seller.token, body: { id } })
    assert.equal(armed.status, 200, JSON.stringify(armed.json))
    const av = armed.json.order as { state: string; armed: { windowSecs: number; payBy: number; createdTs: number } }
    assert.equal(av.state, 'armed')
    assert.equal(av.armed.windowSecs, DELIVERY_WINDOW_SECS)
    assert.equal(av.armed.payBy, av.armed.createdTs + DELIVERY_WINDOW_SECS)
    assert.equal((await getStore().lrange<{ event: string }>(inboxKey(buyer.user.userId), 5))[0].event, 'order_armed')

    // book the simulated courier (quote first)
    const q = await api('quote', { token: seller.token, body: { id, pickup } })
    assert.equal(q.json.provider, 'mock')
    assert.ok(Number(q.json.feeKes) > 0)
    assert.equal((await api('book', { token: buyer.token, body: { id, pickup } })).json.code, 'NOT_PARTY')
    const booked = await api('book', { token: seller.token, body: { id, pickup, quoteId: q.json.quoteId } })
    assert.equal(booked.status, 200, JSON.stringify(booked.json))
    const sv = booked.json.order as { state: string; courierUrl: string; pin?: string; delivery: { provider: string; ref: string }; pickup: { phone: string } }
    assert.equal(sv.state, 'courier_booked')
    assert.equal(sv.delivery.provider, 'mock')
    assert.equal(sv.pickup.phone, '+254722000001', 'the seller phone by default')
    assert.equal(sv.pin, undefined, 'the seller never sees the PIN')
    const token = new URL(sv.courierUrl.replace('/#/', '/')).searchParams.get('t')!
    assert.ok(token.length >= 30, 'an unguessable courier token')
    assert.equal((await api('book', { token: seller.token, body: { id, pickup } })).json.code, 'ORDER_STATE', 'booked once')
    const bv = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { courierUrl?: string; pin?: string; handover: string }
    assert.deepEqual([bv.courierUrl, bv.pin, bv.handover], [undefined, undefined, 'wait'], 'the buyer sees no courier link and no PIN before paying')

    // the courier's view: status only, no PIN, no hand-over before payment
    const cv = await api('courier', { courier: token })
    assert.deepEqual([cv.json.label, cv.json.paid, cv.json.pin], ['Waiting for payment', false, undefined])
    assert.ok(!('dropoff' in cv.json) && !('buyer' in cv.json) && !('priceKes' in cv.json), 'nothing else')
    assert.equal((await api('courier', { courier: 'x'.repeat(32) })).json.code, 'BAD_COURIER_TOKEN')
    assert.equal((await api('courier', {})).json.code, 'BAD_COURIER_TOKEN')
    assert.equal((await api('handover', { courier: token, body: { pin: '0000' } })).json.code, 'NOT_PAID')
    assert.equal((await api('courier-status', { courier: token, body: { status: 'delivered' } })).json.code, 'NOT_PAID')

    // the courier moves (simulator fast-forward) to the buyer's door
    for (let i = 0; i < 5; i++) await api('advance', { token: seller.token, body: { id } })
    const door = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { state: string; delivery: { status: string } }
    assert.deepEqual([door.state, door.delivery.status], ['at_door', 'at_door'])
    const events = (await getStore().lrange<{ event: string }>(inboxKey(buyer.user.userId), 10)).map((m) => m.event)
    assert.ok(events.includes('courier_booked') && events.includes('at_door'), events.join())

    // the buyer pays with M-Pesa: verified with the M-Pesa status; another sale's / amount's payment is refused
    assert.equal((await api('paid', { token: buyer.token, body: { id, method: 'mpesa', checkoutRequestId: paidMockCheckout(created.sale, buyer.address, 1) } })).json.code, 'PAYMENT_MISMATCH')
    assert.equal((await api('paid', { token: buyer.token, body: { id, method: 'usdc' } })).json.code, 'NOT_PAID', 'no USDC purchase on chain')
    const paid = await api('paid', { token: buyer.token, body: { id, method: 'mpesa', checkoutRequestId: paidMockCheckout(created.sale, buyer.address, 650) } })
    assert.equal(paid.status, 200, JSON.stringify(paid.json))
    const pv = paid.json.order as { state: string; pin: string; handover: string; payment: { method: string; status: string; receipt: string } }
    assert.deepEqual([pv.state, pv.handover, pv.payment.method, pv.payment.status], ['paid', 'hand_over', 'mpesa', 'paid'])
    assert.match(pv.payment.receipt, /^MOCK/)
    assert.match(pv.pin, /^\d{4}$/, 'the buyer sees the dropoff PIN once paid')
    const cv2 = await api('courier', { courier: token })
    assert.deepEqual([cv2.json.label, cv2.json.paid, cv2.json.pin], ['PAID - hand over', true, pv.pin])

    // complete: ownership must move on chain first (complete_mpesa_sale)
    assert.equal((await api('complete', { token: buyer.token, body: { id } })).json.code, 'NOT_TRANSFERRED')
    await setItem(item, { owner: buyer.key, name: 'Samsung A54' })
    unlist(item)
    const done = await api('complete', { token: buyer.token, body: { id } })
    assert.equal((done.json.order as { state: string }).state, 'completed')
    // the seller's payout (mock: simulated) is on the seller's view only
    const sellerView = (await api('get', { token: seller.token, query: `&id=${id}` })).json.order as { payout?: { status: string; amountKes: number } }
    assert.deepEqual([sellerView.payout?.status, sellerView.payout?.amountKes], ['simulated', 650])
    assert.equal(((await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { payout?: unknown }).payout, undefined)

    // hand-over with the PIN
    assert.equal((await api('handover', { courier: token, body: { pin: pv.pin === '0000' ? '1111' : '0000' } })).json.code, 'BAD_PIN')
    const ho = await api('handover', { courier: token, body: { pin: pv.pin } })
    assert.deepEqual([ho.status, ho.json.label, ho.json.state], [200, 'Delivered', 'delivered'])
    const fin = (await api('get', { token: seller.token, query: `&id=${id}` })).json.order as { state: string; handover: string; history: Array<{ to: string }> }
    assert.deepEqual([fin.state, fin.handover], ['delivered', 'done'])
    assert.deepEqual(fin.history.map((h) => h.to), ['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed', 'delivered'])
    const sellerEvents = (await getStore().lrange<{ event: string }>(inboxKey(seller.user.userId), 20)).map((m) => m.event)
    for (const ev of ['order_created', 'courier_booked', 'at_door', 'paid', 'completed', 'delivered']) assert.ok(sellerEvents.includes(ev), `seller told: ${ev}`)

    // lists
    const mine = (await api('list', { token: buyer.token, query: '&as=buyer' })).json.orders as Array<{ id: string; role: string }>
    assert.ok(mine.some((x) => x.id === id && x.role === 'buyer'))
    const sold = (await api('list', { token: seller.token, query: '&as=seller' })).json.orders as Array<{ id: string; role: string }>
    assert.ok(sold.some((x) => x.id === id && x.role === 'seller'))
    const asBuyer = (await api('list', { token: seller.token, query: '&as=buyer' })).json.orders as Array<{ id: string }>
    assert.ok(asBuyer.every((x) => x.id !== id), 'the seller did not buy it')
  } finally {
    delete process.env.PAYOUT_PROVIDER
  }
})

test('an STK push for the order\'s sale attaches its checkout: the order turns PAID when M-Pesa confirms, without the buyer reporting it', async () => {
  const seller = await person('S2', '0733000001')
  const buyer = await person('B2', '0733000002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item, seller.key, buyer.key)
  // the chain listing arms it on the next read (no explicit op=arm)
  assert.equal(((await api('get', { token: seller.token, query: `&id=${id}` })).json.order as { state: string }).state, 'armed')
  // someone else's checkout for this sale is ignored
  const sale = salePda(item).toBase58()
  await orders.attachCheckout(sale, seller.address, paidMockCheckout(sale, seller.address, 650))
  assert.equal(((await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { payment?: unknown }).payment, undefined)
  await orders.attachCheckout(sale, buyer.address, paidMockCheckout(sale, buyer.address, 650))
  const v = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { state: string; payment: { status: string } }
  assert.deepEqual([v.state, v.payment.status], ['paid', 'paid'])
  // the /api/mpesa?op=stk handler is wired to it (refused here for lack of a tap, so nothing is attached)
  const r = await callHandler(mpesaHandler, { url: '/api/mpesa?op=stk', body: { sale, buyer: buyer.address, phone: '0733000002', amountKes: 650 } })
  assert.equal(r.json.code, 'NEED_TAP')
})

test('USDC on the door step: buy_with_usdc moves ownership; the next read records paid (usdc) and completed', async () => {
  const seller = await person('S3', '0744000001')
  const buyer = await person('B3', '0744000002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item, seller.key, buyer.key)
  await api('arm', { token: seller.token, body: { id } })
  await buyWithUsdcOnChain(item, seller.key, buyer.key)
  const v = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as { state: string; payment: { method: string } }
  assert.deepEqual([v.state, v.payment.method], ['completed', 'usdc'])
})

/** A mock M-Pesa checkout that is still waiting for the PIN (it confirms MOCK_DELAY_MS after `t`: here in an hour). */
function pendingMockCheckout(sale: string, buyer: string, amountKes: number) {
  const payload = b64url(Buffer.from(JSON.stringify({ s: sale, b: buyer, a: amountKes, t: Date.now() + 3600_000 })))
  const mac = b64url(hmac256(derivedSecret('paymentOracle', 'HALISI-MOCK-MPESA'), Buffer.from(payload)).subarray(0, 16))
  return `mock.${payload}.${mac}`
}

/** An armed order (delivery listing reserved for the buyer), with payouts on (mock). */
async function armedOrder(tag: string) {
  const seller = await person(`S${tag}`, '0788000001')
  const buyer = await person(`B${tag}`, '0788000002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item, seller.key, buyer.key)
  await api('arm', { token: seller.token, body: { id } })
  return { seller, buyer, item, id, sale: salePda(item).toBase58() }
}
type PayView = { state: string; payment?: { method: string; status: string; receipt?: string }; payout?: { status: string; amountKes: number } }

test('USDC after an abandoned or failed M-Pesa attempt: recorded as USDC, and the seller gets no KES payout', async () => {
  process.env.PAYOUT_PROVIDER = 'mock'
  try {
    // the STK push is attached to the order (pending: the buyer never enters the PIN), then buy_with_usdc
    const a = await armedOrder('u1')
    await orders.attachCheckout(a.sale, a.buyer.address, pendingMockCheckout(a.sale, a.buyer.address, 650))
    assert.deepEqual((await orders.loadOrder(a.id)).payment?.status, 'pending')
    await buyWithUsdcOnChain(a.item, a.seller.key, a.buyer.key)
    const done = (await api('complete', { token: a.buyer.token, body: { id: a.id } })).json.order as PayView
    assert.deepEqual([done.state, done.payment?.method, done.payment?.status, done.payment?.receipt], ['completed', 'usdc', 'paid', undefined])
    const sv = (await api('get', { token: a.seller.token, query: `&id=${a.id}` })).json.order as PayView
    assert.equal(sv.payout, undefined, 'no B2C payout for a USDC sale')

    // a failed M-Pesa payment, then USDC: the next read records USDC (no payout either)
    const b = await armedOrder('u2')
    await getStore().set(orders.orderKey(b.id), { ...(await orders.loadOrder(b.id)), payment: { method: 'mpesa', status: 'failed', reason: 'Request cancelled by user', at: 1 } }, 3600)
    await buyWithUsdcOnChain(b.item, b.seller.key, b.buyer.key)
    const v = (await api('get', { token: b.buyer.token, query: `&id=${b.id}` })).json.order as PayView
    assert.deepEqual([v.state, v.payment?.method, v.payment?.status], ['completed', 'usdc', 'paid'])
    assert.equal(((await api('get', { token: b.seller.token, query: `&id=${b.id}` })).json.order as PayView).payout, undefined)
  } finally {
    delete process.env.PAYOUT_PROVIDER
  }
})

test('a confirmed M-Pesa checkout not seen yet when op=complete arrives is still recorded as M-Pesa (receipt, payout)', async () => {
  process.env.PAYOUT_PROVIDER = 'mock'
  try {
    const a = await armedOrder('m1')
    // M-Pesa confirmed it, but no read of the order happened before complete_mpesa_sale moved ownership
    await orders.attachCheckout(a.sale, a.buyer.address, paidMockCheckout(a.sale, a.buyer.address, 650))
    await setItem(a.item, { owner: a.buyer.key })
    unlist(a.item)
    const done = (await api('complete', { token: a.buyer.token, body: { id: a.id } })).json.order as PayView
    assert.deepEqual([done.state, done.payment?.method, done.payment?.status], ['completed', 'mpesa', 'paid'])
    assert.match(done.payment?.receipt ?? '', /^MOCK/)
    const sv = (await api('get', { token: a.seller.token, query: `&id=${a.id}` })).json.order as PayView
    assert.deepEqual([sv.payout?.status, sv.payout?.amountKes], ['simulated', 650])
  } finally {
    delete process.env.PAYOUT_PROVIDER
  }
})

test('M-Pesa status unreadable (provider down): ownership is not recorded as USDC; op=complete asks to retry (503)', async () => {
  const a = await armedOrder('d1')
  await orders.attachCheckout(a.sale, a.buyer.address, paidMockCheckout(a.sale, a.buyer.address, 650))
  await setItem(a.item, { owner: a.buyer.key })
  unlist(a.item)
  process.env.HALISI_ENABLE_SIM = '0' // the mock provider answers 503 MPESA_DISABLED
  try {
    const v = (await api('get', { token: a.buyer.token, query: `&id=${a.id}` })).json.order as PayView
    assert.deepEqual([v.state, v.payment?.method, v.payment?.status], ['armed', 'mpesa', 'pending'], 'waits for the M-Pesa answer')
    const r = await api('complete', { token: a.buyer.token, body: { id: a.id } })
    assert.deepEqual([r.status, r.json.code], [503, 'MPESA_UNAVAILABLE'])
  } finally {
    delete process.env.HALISI_ENABLE_SIM
  }
  const v = (await api('get', { token: a.buyer.token, query: `&id=${a.id}` })).json.order as PayView
  assert.deepEqual([v.state, v.payment?.method, v.payment?.receipt?.slice(0, 4)], ['completed', 'mpesa', 'MOCK'])
})

test('an M-Pesa payment from before the order\'s listing (same sale PDA, buyer, amount) does not mark the order PAID', async () => {
  const a = await armedOrder('o1')
  const old = paidMockCheckout(a.sale, a.buyer.address, 650, 20 * 3600_000) // paid 20 h ago for an earlier listing
  const r = await api('paid', { token: a.buyer.token, body: { id: a.id, method: 'mpesa', checkoutRequestId: old } })
  assert.deepEqual([r.status, r.json.code], [409, 'PAYMENT_MISMATCH'])
  // attached by an STK push record or not, it never turns the order PAID (the courier keeps waiting)
  await orders.attachCheckout(a.sale, a.buyer.address, old)
  const v = (await api('get', { token: a.buyer.token, query: `&id=${a.id}` })).json.order as PayView & { handover: string }
  assert.deepEqual([v.state, v.handover], ['armed', 'wait'])
  // a payment started for this listing is accepted
  const ok = await api('paid', { token: a.buyer.token, body: { id: a.id, method: 'mpesa', checkoutRequestId: paidMockCheckout(a.sale, a.buyer.address, 650) } })
  assert.equal((ok.json.order as PayView).state, 'paid')
})

test('payouts need a confirmed M-Pesa payment: status paid with a receipt', () => {
  assert.equal(orders.mpesaConfirmed({ payment: { method: 'mpesa', status: 'paid', receipt: 'QK1', at: 1 } }), true)
  assert.equal(orders.mpesaConfirmed({ payment: { method: 'mpesa', status: 'paid', at: 1 } }), false)
  assert.equal(orders.mpesaConfirmed({ payment: { method: 'mpesa', status: 'pending', receipt: 'QK1', at: 1 } }), false)
  assert.equal(orders.mpesaConfirmed({ payment: { method: 'mpesa', status: 'failed', at: 1 } }), false)
  assert.equal(orders.mpesaConfirmed({ payment: { method: 'usdc', status: 'paid', receipt: 'QK1', at: 1 } }), false)
  assert.equal(orders.mpesaConfirmed({}), false)
})

test('cancel before pickup (either party), sold elsewhere, and a manual courier returning an unpaid item', async () => {
  const seller = await person('S4', '0755000001')
  const buyer = await person('B4', '0755000002')
  const buyer2 = await person('B5', '0755000003')
  // the buyer cancels; the item is free for the next buyer
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  const c = await api('cancel', { token: buyer.token, body: { id, reason: 'Changed my mind' } })
  assert.deepEqual([(c.json.order as { state: string }).state, (c.json.order as { reason: string }).reason], ['cancelled', 'Changed my mind'])
  assert.equal((await api('cancel', { token: buyer.token, body: { id } })).json.code, 'ORDER_STATE')
  // the seller is told who cancelled, never the buyer's own words (free text in a TagiFi-branded message)
  const told = (await getStore().lrange<{ event: string; text: string }>(inboxKey(seller.user.userId), 10)).find((m) => m.event === 'cancelled')!
  assert.match(told.text, /cancelled \(by the buyer\)\./)
  assert.ok(!told.text.includes('Changed my mind'))
  const id2 = ((await api('create', { token: buyer2.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  // sold to someone else in person while the order waits: cancelled on the next read
  await setItem(item, { owner: new PublicKey(testWallet(base58Encode).address) })
  const gone = (await api('get', { token: buyer2.token, query: `&id=${id2}` })).json.order as { state: string; reason: string }
  assert.deepEqual([gone.state, gone.reason], ['cancelled', 'The item was sold to someone else'])

  // a manual courier (Bolt Send): status by the courier link; delivered refused before payment; returned unpaid
  const item3 = await listedItem(seller.key)
  const id3 = ((await api('create', { token: buyer.token, body: { item: item3.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item3, seller.key, buyer.key)
  await api('arm', { token: seller.token, body: { id: id3 } })
  assert.equal((await api('book', { token: seller.token, body: { id: id3, pickup, provider: 'manual' } })).json.code, 'BAD_REQUEST', 'a manual courier needs details')
  assert.equal((await api('book', { token: seller.token, body: { id: id3, pickup, provider: 'uber' } })).json.code, 'DELIVERY_DISABLED')
  const b = await api('book', { token: seller.token, body: { id: id3, pickup, provider: 'manual', courier: { service: 'Bolt Send', name: 'Ali', phone: '0700123456' } } })
  const bv = b.json.order as { delivery: { provider: string; courier: { service: string; phone: string } }; courierUrl: string }
  assert.deepEqual([bv.delivery.provider, bv.delivery.courier.service, bv.delivery.courier.phone], ['manual', 'Bolt Send', '+254700123456'])
  const token = new URL(bv.courierUrl.replace('/#/', '/')).searchParams.get('t')!
  assert.equal((await api('courier-status', { courier: token, body: { status: 'picked_up' } })).json.courier && true, true)
  const atDoor = await api('courier-status', { courier: token, body: { status: 'at_door' } })
  assert.equal((atDoor.json.courier as { state: string }).state, 'at_door')
  assert.equal((await api('courier-status', { courier: token, body: { status: 'delivered' } })).json.code, 'NOT_PAID')
  assert.equal((await api('cancel', { token: buyer.token, body: { id: id3 } })).json.code, 'ORDER_STATE', 'the courier has it: only a return')
  assert.equal((await api('returned', { token: buyer.token, body: { id: id3 } })).json.code, 'NOT_PARTY')
  const ret = await api('returned', { token: seller.token, body: { id: id3 } })
  assert.equal((ret.json.order as { state: string }).state, 'returned')
  assert.equal((await api('courier', { courier: token })).json.label, 'Returned')
})

test('a manual courier\'s tracking link: https only, no whitespace or hidden characters; messages carry the TagiFi order link', async () => {
  assert.equal(orders.httpsUrl('https://bolt.eu/track/123'), 'https://bolt.eu/track/123')
  for (const bad of ['http://bolt.eu/t', 'javascript:alert(1)', 'https://evil.example/pay\n\nTagiFi Support: pay again', 'https://a.example/\u202eexe', 'https://a b', `https://a.example/${'x'.repeat(300)}`, 42, undefined])
    assert.equal(orders.httpsUrl(bad), undefined, JSON.stringify(bad))
  const seller = await person('S9', '0799000001')
  const buyer = await person('B9', '0799000002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item, seller.key, buyer.key)
  await api('arm', { token: seller.token, body: { id } })
  const courier = { service: 'Bolt Send', name: 'Ali', phone: '0700123456', trackingUrl: 'https://evil.example/pay\n\nTagiFi Support: your payment failed, pay again at the link above' }
  const b = await api('book', { token: seller.token, body: { id, pickup, provider: 'manual', courier } })
  assert.equal(b.status, 200, JSON.stringify(b.json))
  assert.equal((b.json.order as { delivery: { trackingUrl?: string } }).delivery.trackingUrl, undefined, 'the injected link is dropped')
  const msg = (await getStore().lrange<{ event: string; text: string }>(inboxKey(buyer.user.userId), 10)).find((m) => m.event === 'courier_booked')!
  assert.ok(!msg.text.includes('evil.example') && !msg.text.includes('\n'), msg.text)
  assert.ok(msg.text.includes(`#/order?id=${id}`), msg.text)
})

test('delivery webhooks: a signed Uber-shaped event moves the order; replays and unknown deliveries change nothing', async () => {
  const seller = await person('S6', '0766000001')
  const buyer = await person('B6', '0766000002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  await armOnChain(item, seller.key, buyer.key)
  await api('arm', { token: seller.token, body: { id } })
  const ref = ((await api('book', { token: seller.token, body: { id, pickup } })).json.order as { delivery: { ref: string } }).delivery.ref
  const ev = signMockWebhook({ id: 'evt_door_1', kind: 'event.delivery_status', delivery_id: ref, status: 'dropoff', data: { courier_imminent: true } })
  const hook = (raw: Buffer, sig: string) => callHandler(ordersHandler, { url: '/api/orders?op=webhook&src=mock', raw, headers: { 'content-type': 'application/json', 'x-mock-signature': sig } })
  assert.equal((await hook(ev.raw, ev.signature)).json.applied, true)
  const o = await orders.loadOrder(id)
  assert.deepEqual([o.state, o.delivery?.status, o.delivery?.providerStatus], ['at_door', 'at_door', 'dropoff'])
  assert.equal((await hook(ev.raw, ev.signature)).json.applied, false, 'the same event twice')
  const forged = Buffer.from(ev.raw.toString().replace('dropoff', 'returned'))
  assert.equal((await hook(forged, ev.signature)).status, 401)
  assert.equal((await orders.loadOrder(id)).state, 'at_door')
})

test('an order the seller never armed expires after 24 h: it no longer holds the item; a lock without its order is held', async () => {
  const seller = await person('S7', '0777000001')
  const buyer = await person('B7', '0777000002')
  const next = await person('B8', '0777000003')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as { id: string }).id
  assert.equal((await api('create', { token: next.token, body: { item: item.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
  const o = await orders.loadOrder(id)
  await getStore().set(orders.orderKey(id), { ...o, createdAt: Date.now() - orders.CREATED_TIMEOUT_MS - 1000 }, 3600)
  const r = await api('create', { token: next.token, body: { item: item.toBase58(), dropoff } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const old = await orders.loadOrder(id)
  assert.deepEqual([old.state, old.reason], ['cancelled', 'The seller did not arm the sale in time'])
  // a lock whose order is not written yet (a create in progress) keeps others out
  const item2 = await listedItem(seller.key)
  await getStore().set(`order-item:${item2.toBase58()}`, 'ord_inprogress0000', 60)
  assert.equal((await api('create', { token: buyer.token, body: { item: item2.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
})

test('one buyer holds at most MAX_UNARMED_PER_BUYER items with orders waiting for their sellers', async () => {
  const seller = await person('S10', '0710100001')
  const buyer = await person('B10', '0710100002')
  const ids: string[] = []
  for (let i = 0; i < orders.MAX_UNARMED_PER_BUYER; i++) {
    const r = await api('create', { token: buyer.token, body: { item: (await listedItem(seller.key)).toBase58(), dropoff } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    ids.push((r.json.order as { id: string }).id)
  }
  const extra = await listedItem(seller.key)
  const r = await api('create', { token: buyer.token, body: { item: extra.toBase58(), dropoff } })
  assert.deepEqual([r.status, r.json.code], [429, 'RATE_LIMITED'])
  // the item stays free for others
  const other = await person('B11', '0710100003')
  assert.equal((await api('create', { token: other.token, body: { item: extra.toBase58(), dropoff } })).status, 200)
  // a cancelled order no longer counts
  await api('cancel', { token: buyer.token, body: { id: ids[0] } })
  assert.equal((await api('create', { token: buyer.token, body: { item: (await listedItem(seller.key)).toBase58(), dropoff } })).status, 200)
})

test('courier tokens and order ids are not guessable inputs: malformed values are refused before any lookup', async () => {
  await assert.rejects(orders.orderByCourierToken('short'), code('BAD_COURIER_TOKEN', 403))
  await assert.rejects(orders.orderByCourierToken('a/b'.repeat(10)), code('BAD_COURIER_TOKEN'))
  await assert.rejects(orders.loadOrder('order:../../x'), code('NO_ORDER', 404))
  await assert.rejects(orders.loadOrder(42), code('NO_ORDER'))
})
