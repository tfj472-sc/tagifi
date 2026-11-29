// Wallet-to-wallet payments (the default: PAYMENTS_MPESA unset), against a stubbed Solana RPC whose accounts are made
// with the real IDL: /api/health says mode.mpesa 'off', every /api/mpesa operation answers 503 MPESA_DISABLED, and a
// marketplace order turns PAID only when the chain shows the buy_with_usdc purchase by its reserved buyer (the item's
// newest TransferRecord), never because a client says so.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'
import { callHandler, testPrivy, testWallet } from './_support.js'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'wallet-orders-test-app'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
process.env.PRIVY_APP_ID = APP_ID
process.env.ORDER_SYNC_SECS = '0'
for (const k of [
  'PAYMENTS_MPESA', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET',
  'MPESA_PASSKEY', 'MPESA_CALLBACK_URL', 'MPESA_CALLBACK_SECRET', 'DELIVERY_PROVIDER', 'MESSAGING_PROVIDER', 'PAYOUT_PROVIDER', 'UBER_DIRECT_CLIENT_ID', 'HALISI_ENABLE_SIM',
  'VERCEL', 'NODE_ENV',
])
  delete process.env[k]
const { base58Encode, b64url, hmac256 } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const auth = await import('../api/_lib/auth.js')
const orders = await import('../api/_lib/orders.js')
const { mpesaEnabled } = await import('../api/_lib/config.js')
const { default: ordersHandler } = await import('../api/orders.js')
const { default: mpesaHandler } = await import('../api/mpesa.js')
const { default: healthHandler } = await import('../api/health.js')
const { itemPda, salePda, xferPda, decodeTransferRecord, fetchTransferRecord, TRANSFER_KINDS } = await import('../api/_lib/chain.js')
const { SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { derivedSecret } = await import('../api/_lib/keys.js')
const { inboxKey } = await import('../api/_lib/integrations/messaging/mock.js')
const { renderTemplate } = await import('../api/_lib/integrations/messaging/templates.js')
const { getStore } = await import('../api/_lib/store.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
type Key = InstanceType<typeof PublicKey>

// ---- stubbed RPC ----
const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
const coder = new BorshAccountsCoder(idl as never)
const accounts = new Map<string, Buffer>()
const rpcMethods: string[] = []
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const req = JSON.parse(String(init.body)) as { method: string; params: [string] }
  rpcMethods.push(req.method)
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
const now = () => Math.floor(Date.now() / 1000)
const USDC = 5_000_000

async function person(name: string, phone: string) {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  const { registerAccount } = await import('../api/_lib/account.js')
  await registerAccount(user, { displayName: name, phone, roles: ['buyer', 'seller'], wallet: w.address, consent: true })
  return { ...w, user, key: new PublicKey(w.address), token: privy.token(user.userId) }
}

async function setItem(item: Key, o: { owner: Key; transferCount?: number; name?: string }) {
  accounts.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(item.toBuffer()), issuer: PublicKey.unique(), owner: o.owner, status: { Active: {} }, name: o.name ?? 'Tecno Spark 20',
      category: 'phone', serial_hash: Array(32).fill(0), last_counter: 3, transfer_count: o.transferCount ?? 1, registered_ts: new BN(1), stolen_ts: new BN(0),
      stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
}
async function setSale(item: Key, o: { seller: Key; priceUsdc?: number; priceKes?: number; createdTs?: number; windowSecs?: number; reserved?: Key }) {
  accounts.set(
    salePda(item).toBase58(),
    await coder.encode('Sale', {
      item, seller: o.seller, price_usdc: new BN(o.priceUsdc ?? USDC), price_kes: new BN(o.priceKes ?? 0), created_ts: new BN(o.createdTs ?? now()), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}
type Kind = (typeof TRANSFER_KINDS)[number]
/** The item's index-th TransferRecord on the stubbed chain. */
async function setRecord(item: Key, index: number, o: { from: Key; to: Key; kind: Kind; priceUsdc?: number; priceKes?: number; ts?: number }) {
  accounts.set(
    xferPda(item, index).toBase58(),
    await coder.encode('TransferRecord', {
      item, index, from: o.from, to: o.to, kind: { [o.kind]: {} }, price_usdc: new BN(o.priceUsdc ?? 0), price_kes: new BN(o.priceKes ?? 0), ts: new BN(o.ts ?? now()),
      slot: new BN(42), bump: 253,
    }),
  )
}
/** Ownership moved to `to` on chain: the item's owner and its newest TransferRecord (index 1), the listing closed. */
async function moveOnChain(item: Key, from: Key, to: Key, kind: Kind, o: { priceUsdc?: number; priceKes?: number; ts?: number } = {}) {
  await setItem(item, { owner: to, transferCount: 2 })
  await setRecord(item, 1, { from, to, kind, ...o })
  accounts.delete(salePda(item).toBase58())
}

const dropoff = { address: 'Two Rivers Mall, Limuru Rd', notes: 'Parking B2' }
const pickup = { address: 'The Hub Karen' }
const api = (op: string, o: { token?: string; body?: unknown; query?: string; courier?: string } = {}) =>
  callHandler(ordersHandler, {
    url: `/api/orders?op=${op}${o.query ?? ''}`,
    method: o.body !== undefined ? 'POST' : 'GET',
    body: o.body,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.courier ? { 'x-courier-token': o.courier } : {}) },
  })
type View = { id: string; state: string; handover: string; pin?: string; courierUrl?: string; payment?: { method: string; status: string; record?: string; receipt?: string }; payout?: unknown; armed?: { createdTs: number } }

/** A seller's USDC listing, a buyer's order for it, armed on chain (delivery window, reserved for the buyer), courier at the door. */
async function orderAtTheDoor(tag: string) {
  const seller = await person(`Seller${tag}`, '0722100001')
  const buyer = await person(`Buyer${tag}`, '0722100002')
  const item = itemPda(nacl.randomBytes(32))
  await setItem(item, { owner: seller.key })
  await setSale(item, { seller: seller.key, createdTs: now() - 600 })
  const c = await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })
  assert.equal(c.status, 200, JSON.stringify(c.json))
  const id = (c.json.order as View).id
  await setSale(item, { seller: seller.key, reserved: buyer.key, windowSecs: DELIVERY_WINDOW_SECS, createdTs: now() - 60 })
  const armed = await api('arm', { token: seller.token, body: { id } })
  assert.equal(armed.status, 200, JSON.stringify(armed.json))
  const booked = await api('book', { token: seller.token, body: { id, pickup } })
  assert.equal(booked.status, 200, JSON.stringify(booked.json))
  const courier = new URL((booked.json.order as View).courierUrl!.replace('/#/', '/')).searchParams.get('t')!
  let v = booked.json.order as View
  for (let i = 0; i < 6 && v.state !== 'at_door'; i++) v = (await api('advance', { token: seller.token, body: { id } })).json.order as View
  assert.equal(v.state, 'at_door')
  return { seller, buyer, item, id, courier, armedTs: (armed.json.order as View).armed!.createdTs }
}

test('M-Pesa is off by default: /api/health says mode.mpesa off; every /api/mpesa operation answers 503 MPESA_DISABLED', async () => {
  assert.equal(mpesaEnabled(), false)
  const h = await callHandler(healthHandler, { url: '/api/health' })
  assert.equal((h.json.mode as { mpesa: string }).mpesa, 'off')
  assert.ok(!(h.json.warnings as string[]).some((w) => /mock M-Pesa/.test(w)), 'the simulator warning no longer mentions mock M-Pesa')
  const calls: Array<{ url: string; body?: unknown }> = [
    { url: '/api/mpesa?op=stk', body: { sale: 'x', buyer: 'y', phone: '0712345678', amountKes: 1 } },
    { url: '/api/mpesa?op=status&id=mock.x.y' },
    { url: '/api/mpesa?op=callback&s=whatever', body: { Body: {} } },
    { url: '/api/mpesa?op=payout', body: { orderId: 'ord_x', admin: {} } },
    { url: '/api/mpesa?op=payout-result&s=whatever', body: {} },
  ]
  for (const c of calls) {
    const r = await callHandler(mpesaHandler, { url: c.url, body: c.body })
    assert.deepEqual([r.status, r.json.code], [503, 'MPESA_DISABLED'], c.url)
    assert.match(String(r.json.error), /USDC/)
  }
  // PAYMENTS_MPESA=1 brings M-Pesa back (mock while the simulator is on), with the same handlers
  process.env.PAYMENTS_MPESA = '1'
  try {
    assert.equal(((await callHandler(healthHandler, { url: '/api/health' })).json.mode as { mpesa: string }).mpesa, 'mock')
    const r = await callHandler(mpesaHandler, { url: '/api/mpesa?op=stk', body: { sale: PublicKey.unique().toBase58(), buyer: PublicKey.unique().toBase58(), phone: '0712345678', amountKes: 650 } })
    assert.equal(r.json.code, 'NEED_TAP', 'the M-Pesa checks run again')
  } finally {
    delete process.env.PAYMENTS_MPESA
  }
})

test('TransferRecord decoder agrees with the real IDL; xferPda matches the app', async () => {
  const item = PublicKey.unique()
  const from = PublicKey.unique()
  const to = PublicKey.unique()
  for (const [i, kind] of TRANSFER_KINDS.entries()) {
    const data = await coder.encode('TransferRecord', {
      item, index: 7 + i, from, to, kind: { [kind]: {} }, price_usdc: new BN('18446744073709551615'), price_kes: new BN(650 + i), ts: new BN(-5), slot: new BN(123456789), bump: 9,
    })
    const r = decodeTransferRecord(data)
    assert.deepEqual(
      [r.item, r.index, r.from, r.to, r.kind, r.priceUsdc, r.priceKes, r.ts, r.slot],
      [item.toBase58(), 7 + i, from.toBase58(), to.toBase58(), kind, 18446744073709551615n, BigInt(650 + i), -5, 123456789],
    )
  }
  assert.throws(() => decodeTransferRecord(Buffer.alloc(142)), /not a TransferRecord/)
  const app = await import('../src/lib/pdas.js')
  assert.equal(xferPda(item, 3).toBase58(), (app.xferPda as (i: Key, n: number) => Key)(item, 3).toBase58())
  assert.equal(await fetchTransferRecord(item, 99), null)
})

test('wallet only: an order needs a USDC price', async () => {
  const seller = await person('KesOnly', '0733100001')
  const buyer = await person('KesBuyer', '0733100002')
  const item = itemPda(nacl.randomBytes(32))
  await setItem(item, { owner: seller.key })
  await setSale(item, { seller: seller.key, priceUsdc: 0, priceKes: 650 })
  const r = await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })
  assert.deepEqual([r.status, r.json.code], [409, 'NO_USDC_PRICE'])
  await setSale(item, { seller: seller.key, priceUsdc: USDC, priceKes: 650 })
  assert.equal((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).status, 200)
})

test('wallet-only order lifecycle: PAID only once the chain shows buy_with_usdc by the reserved buyer; then hand-over with the PIN', async () => {
  const a = await orderAtTheDoor('L')
  const view = async (who = a.buyer.token) => (await api('get', { token: who, query: `&id=${a.id}` })).json.order as View

  // nothing on chain yet: the courier waits; the buyer's word is not enough
  assert.deepEqual([(await api('courier', { courier: a.courier })).json.label, (await api('courier', { courier: a.courier })).json.pin], ['Waiting for payment', undefined])
  for (const body of [{ id: a.id }, { id: a.id, method: 'usdc' }]) {
    const r = await api('paid', { token: a.buyer.token, body })
    assert.deepEqual([r.status, r.json.code], [409, 'NOT_PAID'], JSON.stringify(body))
  }
  assert.deepEqual((await api('paid', { token: a.buyer.token, body: { id: a.id, method: 'mpesa', checkoutRequestId: 'mock.x.y' } })).json.code, 'MPESA_DISABLED')
  assert.equal((await api('paid', { token: a.buyer.token, body: { id: a.id, method: 'cash' } })).json.code, 'BAD_REQUEST')
  assert.equal((await api('handover', { courier: a.courier, body: { pin: '0000' } })).json.code, 'NOT_PAID')

  // ownership moved, but not by a purchase of this listing: a gift, a sale at another price, a sale from before the
  // delivery listing was armed, a sale to someone else: none of them is a payment for this order
  const cases: Array<[string, () => Promise<void>]> = [
    ['gift', () => moveOnChain(a.item, a.seller.key, a.buyer.key, 'Gift')],
    ['other price', () => moveOnChain(a.item, a.seller.key, a.buyer.key, 'SaleUsdc', { priceUsdc: USDC - 1 })],
    ['before the listing', () => moveOnChain(a.item, a.seller.key, a.buyer.key, 'SaleUsdc', { priceUsdc: USDC, ts: a.armedTs - 3600 })],
    ['another seller', () => moveOnChain(a.item, PublicKey.unique(), a.buyer.key, 'SaleUsdc', { priceUsdc: USDC })],
  ]
  for (const [what, arrange] of cases) {
    await arrange()
    const v = await view()
    assert.deepEqual([v.state, v.payment, v.pin], ['at_door', undefined, undefined], what)
    assert.equal((await api('paid', { token: a.buyer.token, body: { id: a.id } })).json.code, 'NOT_PAID', what)
    assert.equal((await api('complete', { token: a.buyer.token, body: { id: a.id } })).json.code, 'NOT_PAID', what)
    assert.equal((await api('courier', { courier: a.courier })).json.label, 'Waiting for payment', what)
  }

  // the buy_with_usdc purchase: the item's newest TransferRecord is a SaleUsdc from the seller to the reserved buyer
  await moveOnChain(a.item, a.seller.key, a.buyer.key, 'SaleUsdc', { priceUsdc: USDC, ts: a.armedTs + 30 })
  const paid = await api('paid', { token: a.buyer.token, body: { id: a.id } })
  assert.equal(paid.status, 200, JSON.stringify(paid.json))
  const pv = paid.json.order as View
  assert.deepEqual([pv.state, pv.handover, pv.payment?.method, pv.payment?.status, pv.payment?.record], ['completed', 'hand_over', 'usdc', 'paid', xferPda(a.item, 1).toBase58()])
  assert.match(pv.pin ?? '', /^\d{4}$/, 'the buyer sees the dropoff PIN once paid')
  const cv = await api('courier', { courier: a.courier })
  assert.deepEqual([cv.json.label, cv.json.paid, cv.json.pin], ['PAID - hand over', true, pv.pin])
  const ho = await api('handover', { courier: a.courier, body: { pin: pv.pin } })
  assert.deepEqual([ho.json.label, ho.json.state], ['Delivered', 'delivered'])
  const sv = await view(a.seller.token)
  assert.deepEqual([sv.state, sv.payout], ['delivered', undefined], 'no M-Pesa payout for a wallet payment')
  assert.deepEqual(
    (await orders.loadOrder(a.id)).history.map((h) => [h.to, h.by]).slice(-3),
    [['paid', 'buyer'], ['completed', 'buyer'], ['delivered', 'courier']],
  )

  // messages talk about USDC, not M-Pesa or KES
  const buyerMsgs = (await getStore().lrange<{ event: string; text: string }>(inboxKey(a.buyer.user.userId), 20))
  assert.match(buyerMsgs.find((m) => m.event === 'order_armed')!.text, /pay with USDC from your wallet\./)
  const sellerMsgs = (await getStore().lrange<{ event: string; text: string }>(inboxKey(a.seller.user.userId), 20))
  assert.match(sellerMsgs.find((m) => m.event === 'paid')!.text, /\(5 USDC\)/)
  assert.ok(![...buyerMsgs, ...sellerMsgs].some((m) => /M-Pesa|KES/.test(m.text)), 'no M-Pesa or KES wording')
})

test('wallet only: the order turns PAID by itself on the next read (no client report), via buy_with_usdc only', async () => {
  const a = await orderAtTheDoor('S')
  await moveOnChain(a.item, a.seller.key, a.buyer.key, 'SaleUsdc', { priceUsdc: USDC })
  rpcMethods.length = 0
  const v = (await api('courier', { courier: a.courier })).json
  assert.deepEqual([v.label, v.paid], ['PAID - hand over', true], 'the courier link reads the chain too')
  assert.ok(rpcMethods.filter((m) => m === 'getAccountInfo').length >= 2, 'item and TransferRecord read from chain')
  const o = await orders.loadOrder(a.id)
  assert.deepEqual([o.state, o.payment?.method, o.payment?.record], ['completed', 'usdc', xferPda(a.item, 1).toBase58()])
})

test('wallet only: a pending M-Pesa checkout left from before (flag was on) does not block the USDC purchase', async () => {
  const a = await orderAtTheDoor('P')
  const payload = b64url(Buffer.from(JSON.stringify({ s: salePda(a.item).toBase58(), b: a.buyer.address, a: 0, t: Date.now() + 3600_000 })))
  const mac = b64url(hmac256(derivedSecret('paymentOracle', 'HALISI-MOCK-MPESA'), Buffer.from(payload)).subarray(0, 16))
  await getStore().set(orders.orderKey(a.id), { ...(await orders.loadOrder(a.id)), payment: { method: 'mpesa', status: 'pending', checkoutRequestId: `mock.${payload}.${mac}`, at: 1 } }, 3600)
  await moveOnChain(a.item, a.seller.key, a.buyer.key, 'SaleUsdc', { priceUsdc: USDC })
  const done = await api('complete', { token: a.buyer.token, body: { id: a.id } })
  assert.equal(done.status, 200, JSON.stringify(done.json))
  assert.deepEqual([(done.json.order as View).state, (done.json.order as View).payment?.method], ['completed', 'usdc'])
})

test('complete_mpesa_sale on chain (the oracle attested it) counts as M-Pesa without a receipt: no payout', async () => {
  const seller = await person('MpesaS', '0722200001')
  const buyer = await person('MpesaB', '0722200002')
  const item = itemPda(nacl.randomBytes(32))
  await setItem(item, { owner: seller.key })
  await setSale(item, { seller: seller.key, priceKes: 650 })
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as View).id
  await setSale(item, { seller: seller.key, reserved: buyer.key, windowSecs: DELIVERY_WINDOW_SECS, priceKes: 650 })
  assert.equal((await api('arm', { token: seller.token, body: { id } })).status, 200)
  await moveOnChain(item, seller.key, buyer.key, 'SaleMpesa', { priceKes: 700 })
  assert.equal(((await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as View).state, 'armed', 'another KES amount')
  await moveOnChain(item, seller.key, buyer.key, 'SaleMpesa', { priceKes: 650 })
  const v = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as View
  assert.deepEqual([v.state, v.payment?.method, v.payment?.receipt], ['completed', 'mpesa', undefined])
  assert.equal(orders.mpesaConfirmed(await orders.loadOrder(id)), false)
})

test('templates: the default armed message still names M-Pesa (flag on); wallet wording comes from the order', () => {
  assert.match(renderTemplate('order_armed', { item: 'Phone' }), /pay with M-Pesa or USDC\./)
  assert.match(renderTemplate('order_armed', { item: 'Phone', pay: 'USDC from your wallet' }), /pay with USDC from your wallet\./)
  assert.equal(orders.usdcText('5000000'), '5')
  assert.equal(orders.usdcText('1500000'), '1.5')
  assert.equal(orders.usdcText('1'), '0.000001')
  assert.equal(orders.usdcText('nope'), '0')
})
