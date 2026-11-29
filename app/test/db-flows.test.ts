// The account, business and order flows on the Postgres repositories (pg-mem in place of Supabase, injected with
// useDbForTests), against a stubbed Solana RPC whose accounts are made with the real IDL: the same answers and error
// codes as on the Redis store, the records in Postgres (none in the store), unique wallets, compare-and-set on orders
// and business decisions, the item lock, courier links and retention.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'
import { callHandler, pgMemPool, testPrivy, testWallet } from './_support.js'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'db-flows-test-app'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
process.env.PRIVY_APP_ID = APP_ID
process.env.ORDER_SYNC_SECS = '0'
for (const k of [
  'POSTGRES_URL', 'PAYMENTS_MPESA', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET',
  'DELIVERY_PROVIDER', 'MESSAGING_PROVIDER', 'PAYOUT_PROVIDER', 'KYB_PROVIDER', 'UBER_DIRECT_CLIENT_ID', 'HALISI_ENABLE_SIM', 'HALISI_ADMIN_WALLETS', 'VERCEL', 'NODE_ENV',
])
  delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const db = await import('../api/_lib/db/index.js')
const pool = await pgMemPool()
db.useDbForTests(pool)

const auth = await import('../api/_lib/auth.js')
const accounts = await import('../api/_lib/account.js')
const orders = await import('../api/_lib/orders.js')
const biz = await import('../api/_lib/biz.js')
const { default: accountHandler } = await import('../api/account.js')
const { default: ordersHandler } = await import('../api/orders.js')
const { itemPda, salePda, xferPda } = await import('../api/_lib/chain.js')
const { SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { getStore } = await import('../api/_lib/store.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
type Key = InstanceType<typeof PublicKey>

// ---- stubbed RPC ----
const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
const coder = new BorshAccountsCoder(idl as never)
const chain = new Map<string, Buffer>()
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const req = JSON.parse(String(init.body)) as { method: string; params: [string] }
  let result: unknown
  if (req.method === 'getSlot') result = 1_000_000
  else if (req.method === 'getAccountInfo') {
    const data = chain.get(req.params[0])
    result = { context: { slot: 1 }, value: data ? { data: [data.toString('base64'), 'base64'], owner: PROGRAM_ID, lamports: 1, executable: false } : null }
  } else throw new Error(`unexpected RPC ${req.method}`)
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const privy = testPrivy(APP_ID)
auth.setJwksSource(privy.jwks)
const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)
const now = () => Math.floor(Date.now() / 1000)
const USDC = 5_000_000
const rows = async (sql: string, values: unknown[] = []) => (await pool.query(sql, values)).rows

const acct = (op: string, o: { token?: string; body?: unknown } = {}) =>
  callHandler(accountHandler, { url: `/api/account?op=${op}`, method: o.body !== undefined ? 'POST' : 'GET', body: o.body, headers: o.token ? { authorization: `Bearer ${o.token}` } : {} })
const api = (op: string, o: { token?: string; body?: unknown; query?: string; courier?: string } = {}) =>
  callHandler(ordersHandler, {
    url: `/api/orders?op=${op}${o.query ?? ''}`,
    method: o.body !== undefined ? 'POST' : 'GET',
    body: o.body,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.courier ? { 'x-courier-token': o.courier } : {}) },
  })

/** A user with a TagiFi profile (registered through the API) and a wallet linked in Privy. */
async function person(name: string, phone: string) {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  const token = privy.token(user.userId)
  await accounts.registerAccount(user, { displayName: name, phone, roles: ['buyer', 'seller'], wallet: w.address, consent: true })
  return { ...w, user, key: new PublicKey(w.address), token }
}

async function setItem(item: Key, o: { owner: Key; transferCount?: number }) {
  chain.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(item.toBuffer()), issuer: PublicKey.unique(), owner: o.owner, status: { Active: {} }, name: 'Tecno Spark 20',
      category: 'phone', serial_hash: Array(32).fill(0), last_counter: 3, transfer_count: o.transferCount ?? 1, registered_ts: new BN(1), stolen_ts: new BN(0),
      stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
}
async function setSale(item: Key, o: { seller: Key; createdTs?: number; windowSecs?: number; reserved?: Key }) {
  chain.set(
    salePda(item).toBase58(),
    await coder.encode('Sale', {
      item, seller: o.seller, price_usdc: new BN(USDC), price_kes: new BN(0), created_ts: new BN(o.createdTs ?? now()), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}
async function listedItem(seller: Key) {
  const item = itemPda(nacl.randomBytes(32))
  await setItem(item, { owner: seller })
  await setSale(item, { seller, createdTs: now() - 600 })
  return item
}
/** buy_with_usdc on chain: the buyer owns the item, its newest TransferRecord is the sale, the listing is closed. */
async function buyOnChain(item: Key, from: Key, to: Key, ts: number) {
  await setItem(item, { owner: to, transferCount: 2 })
  chain.set(
    xferPda(item, 1).toBase58(),
    await coder.encode('TransferRecord', { item, index: 1, from, to, kind: { SaleUsdc: {} }, price_usdc: new BN(USDC), price_kes: new BN(0), ts: new BN(ts), slot: new BN(42), bump: 253 }),
  )
  chain.delete(salePda(item).toBase58())
}
type View = { id: string; state: string; pin?: string; courierUrl?: string; payment?: { method: string; record?: string }; armed?: { createdTs: number } }
const dropoff = { address: 'Two Rivers Mall, Limuru Rd' }

// ---- accounts ----

test('profiles live in Postgres: register, me, update, a new wallet, delete; nothing in the store', async () => {
  const p = await person('Wanjiru', '0712345678')
  const me = await acct('me', { token: p.token })
  assert.equal(me.status, 200, JSON.stringify(me.json))
  const a = me.json.account as { userId: string; phone: string; whatsappOptIn: boolean; wallet: string }
  assert.deepEqual([a.userId, a.phone, a.whatsappOptIn, a.wallet], [p.user.userId, '+254712345678', false, p.address])
  const stored = await rows('select wallet, body, expires_at from tagifi_profiles where user_id = $1', [p.user.userId])
  assert.equal(stored.length, 1)
  assert.equal(stored[0].wallet, p.address)
  assert.equal((stored[0].body as { displayName: string }).displayName, 'Wanjiru')
  const keep = (stored[0].expires_at as Date).getTime() - Date.now()
  assert.ok(keep > 364 * 86400_000 && keep <= accounts.ACCOUNT_TTL * 1000, '1 year retention')
  assert.equal(await getStore().get(accounts.accountKey(p.user.userId)), null, 'not in the store')
  assert.equal(await getStore().get(accounts.walletKey(p.address)), null)

  const up = await acct('update', { token: p.token, body: { phone: '0110000111', whatsappOptIn: true } })
  assert.equal(up.status, 200, JSON.stringify(up.json))
  assert.deepEqual([(up.json.account as { phone: string }).phone, (up.json.account as { whatsappOptIn: boolean }).whatsappOptIn], ['+254110000111', true])
  assert.equal((await accounts.accountByWallet(p.address))?.userId, p.user.userId)

  // a new wallet (proven by signature): the old one no longer finds the profile
  const w2 = testWallet(base58Encode)
  const ts = Date.now()
  const moved = await acct('update', { token: p.token, body: { wallet: w2.address, walletProof: { ts, signature: w2.signText(auth.walletProofMessage(p.user.userId, w2.address, ts)) } } })
  assert.equal(moved.status, 200, JSON.stringify(moved.json))
  assert.equal(await accounts.accountByWallet(p.address), null)
  assert.equal((await accounts.accountByWallet(w2.address))?.userId, p.user.userId)

  assert.equal((await acct('delete', { token: p.token, body: {} })).json.account, null)
  assert.equal((await acct('me', { token: p.token })).json.account, null)
  assert.equal((await rows('select count(*)::int as n from tagifi_profiles where user_id = $1', [p.user.userId]))[0].n, 0)
  assert.equal(await accounts.accountByWallet(w2.address), null)
})

test('one wallet, one profile: WALLET_TAKEN from the check, and from the unique wallet index when two links race', async () => {
  const p = await person('Otieno', '0722000001')
  const eve = { userId: `did:privy:eve-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [p.address] }
  await assert.rejects(accounts.registerAccount(eve, { displayName: 'Eve', phone: '0722000002', roles: ['buyer'], wallet: p.address, consent: true }), code('WALLET_TAKEN', 409))
  // past the check (a concurrent link): the index refuses it
  const now = Date.now()
  const r = await db.repos().profiles.save(
    { userId: eve.userId, displayName: 'Eve', phone: '+254722000002', whatsappOptIn: false, roles: ['buyer'], wallet: p.address, walletVerifiedBy: 'privy', consentAt: now, createdAt: now, updatedAt: now },
    undefined,
    accounts.ACCOUNT_TTL,
  )
  assert.equal(r, 'wallet_taken')
  assert.equal(await accounts.getAccount(eve.userId), null)
  assert.equal((await accounts.accountByWallet(p.address))?.userId, p.user.userId)
  // an expired profile holds nothing: its wallet is free and it is not read
  await pool.query('update tagifi_profiles set expires_at = $1 where user_id = $2', [new Date(Date.now() - 1000), p.user.userId])
  assert.equal(await accounts.getAccount(p.user.userId), null)
  const fresh = await accounts.registerAccount(eve, { displayName: 'Eve', phone: '0722000002', roles: ['buyer'], wallet: p.address, consent: true })
  assert.equal(fresh.wallet, p.address)
  assert.equal((await accounts.accountByWallet(p.address))?.userId, eve.userId)
})

// ---- business applications ----

test('business applications in Postgres: apply, status, admin list and review; the public badge follows the newest approval', async () => {
  const admin = testWallet(base58Encode)
  process.env.HALISI_ADMIN_WALLETS = admin.address
  let n = 0
  const proof = (op: string, target?: string) => {
    const ts = Date.now() + n++
    return { wallet: admin.address, ts, signature: admin.signText(auth.adminProofMessage(op, admin.address, ts, target)) }
  }
  const review = (a: { id: string; updatedAt: number }, decision: 'approve' | 'reject', note?: string) => ({
    id: a.id, decision, note, updatedAt: a.updatedAt, admin: proof('biz-review', `${a.id}:${decision}:${a.updatedAt}`),
  })
  try {
    const shop = await person('Duka', '0712000999')
    const app = await biz.applyBusiness(shop.user, { consent: true, companyName: 'Duka Ltd', registrationNumber: 'CPR/2012/123456', contact: { name: 'Amina' }, issuerWallet: shop.address })
    assert.deepEqual([app.status, app.kyb.status], ['pending_review', 'verified'])
    assert.equal((await biz.bizStatus(shop.user))?.id, app.id)
    assert.equal(await getStore().get(`biz:${shop.user.userId}`), null, 'not in the store')
    const listed = await biz.listApplications(proof('biz-list'))
    assert.ok(listed.some((a) => a.id === app.id))
    assert.equal(await biz.publicBusiness(shop.address), null, 'not approved yet')

    await assert.rejects(biz.reviewApplication({ id: 'biz_nosuchthing', decision: 'approve', updatedAt: 1, admin: proof('biz-review', 'biz_nosuchthing:approve:1') }), code('NO_APPLICATION', 404))
    await assert.rejects(biz.reviewApplication({ id: app.id, decision: 'approve', admin: proof('biz-review', `${app.id}:approve`) }), code('BAD_REQUEST', 400), 'the version reviewed is required')
    const ok = await biz.reviewApplication(review(app, 'approve', 'fine'))
    assert.equal(ok.status, 'approved')
    assert.deepEqual(await biz.publicBusiness(shop.address), { companyName: 'Duka Ltd', issuerWallet: shop.address, approvedAt: ok.review!.at })
    assert.equal((await rows('select approved_wallet from tagifi_biz_applications where id = $1', [app.id]))[0].approved_wallet, shop.address)
    await assert.rejects(
      biz.applyBusiness(shop.user, { consent: true, companyName: 'Duka Ltd', registrationNumber: 'CPR/2012/123456', contact: { name: 'Amina' }, issuerWallet: shop.address }),
      code('BIZ_APPROVED', 409),
    )

    // another user proves the same issuer wallet and is approved later: the badge shows the newest approval
    const twin = { userId: `did:privy:twin-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [shop.address] }
    const app2 = await biz.applyBusiness(twin, { consent: true, companyName: 'Duka Two Ltd', registrationNumber: 'CPR/2013/123456', contact: { name: 'Baraka', phone: '0712000998' }, issuerWallet: shop.address })
    await biz.reviewApplication(review(app2, 'approve'))
    assert.equal((await biz.publicBusiness(shop.address))?.companyName, 'Duka Two Ltd')
    assert.equal((await rows('select count(*)::int as n from tagifi_biz_applications where approved_wallet = $1', [shop.address]))[0].n, 1, 'one approved business per wallet')
    // a rejection drops it from the badge
    await biz.reviewApplication(review((await biz.bizStatus(twin))!, 'reject', 'duplicate'))
    assert.equal(await biz.publicBusiness(shop.address), null)
    const rejected = (await rows('select status, expires_at from tagifi_biz_applications where id = $1', [app2.id]))[0]
    assert.equal(rejected.status, 'rejected')
    assert.ok((rejected.expires_at as Date).getTime() - Date.now() <= 90 * 86400_000, 'rejected: kept 90 days')

    // re-applying with other details after approval takes the business off the badge until it is reviewed again
    await biz.reviewApplication(review((await biz.bizStatus(shop.user))!, 'approve'))
    assert.equal((await biz.publicBusiness(shop.address))?.companyName, 'Duka Ltd')
    const again = await biz.applyBusiness(shop.user, { consent: true, companyName: 'Duka Ltd', registrationNumber: 'CPR/2012/123457', contact: { name: 'Amina' }, issuerWallet: shop.address })
    assert.deepEqual([again.id, again.status, again.createdAt], [app.id, 'pending_review', app.createdAt])
    assert.equal(await biz.publicBusiness(shop.address), null)

    // a decision on a stale read (the application changed in between) is refused by the repository
    const found = (await db.repos().biz.byId(app.id))!
    await db.repos().biz.put(shop.user.userId, { ...found.app.value, updatedAt: found.app.value.updatedAt + 1 }, found.app.value, 60)
    assert.equal(await db.repos().biz.decide(found.userId, found.app, { ...found.app.value, status: 'approved' }, 60), false)
    // the admin signed the version they read: a re-application since is not approved in its place
    await assert.rejects(biz.reviewApplication(review(again, 'approve')), code('BIZ_CHANGED', 409))
    assert.equal(await biz.publicBusiness(shop.address), null)
    assert.equal((await biz.bizStatus(shop.user))?.status, 'pending_review')
    const now2 = (await biz.bizStatus(shop.user))!
    assert.equal((await biz.reviewApplication(review(now2, 'approve'))).registrationNumber, 'CPR/2012/123457')
  } finally {
    delete process.env.HALISI_ADMIN_WALLETS
  }
})

// ---- orders ----

test('an order in Postgres: create, one active order per item, arm, courier link, USDC on chain, hand-over; the lock is released', async () => {
  const seller = await person('Seller', '0722100001')
  const buyer = await person('Buyer', '0722100002')
  const other = await person('Other', '0722100003')
  const item = await listedItem(seller.key)
  const c = await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })
  assert.equal(c.status, 200, JSON.stringify(c.json))
  const id = (c.json.order as View).id
  const row = (await rows('select item, sale, buyer, buyer_user_id, seller, state, version from tagifi_orders where id = $1', [id]))[0]
  assert.deepEqual(row, { item: item.toBase58(), sale: salePda(item).toBase58(), buyer: buyer.address, buyer_user_id: buyer.user.userId, seller: seller.address, state: 'created', version: 1 })
  assert.deepEqual(
    (await rows('select kind, order_id from tagifi_order_links where ref = $1 or ref = $2 order by kind', [item.toBase58(), salePda(item).toBase58()])).map((r) => [r.kind, r.order_id]),
    [['item', id], ['sale', id]],
  )
  assert.equal(await getStore().get(orders.orderKey(id)), null, 'not in the store')
  assert.deepEqual([(await api('create', { token: other.token, body: { item: item.toBase58(), dropoff } })).json.code], ['ORDER_ACTIVE'])
  assert.match(String((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.error), /You already ordered/)

  // listed for both sides
  const bl = (await api('list', { token: buyer.token })).json.orders as View[]
  const sl = (await api('list', { token: seller.token, query: '&as=seller' })).json.orders as View[]
  assert.deepEqual([bl.map((o) => o.id), sl.map((o) => o.id)], [[id], [id]])
  assert.equal((await api('get', { token: other.token, query: `&id=${id}` })).json.code, 'NOT_PARTY')

  // arm (the chain shows the delivery listing), book the simulated courier, at the door
  await setSale(item, { seller: seller.key, reserved: buyer.key, windowSecs: DELIVERY_WINDOW_SECS, createdTs: now() - 60 })
  const armed = await api('arm', { token: seller.token, body: { id } })
  assert.equal(armed.status, 200, JSON.stringify(armed.json))
  const booked = await api('book', { token: seller.token, body: { id, pickup: { address: 'The Hub Karen' } } })
  assert.equal(booked.status, 200, JSON.stringify(booked.json))
  const courier = new URL((booked.json.order as View).courierUrl!.replace('/#/', '/')).searchParams.get('t')!
  assert.equal((await rows("select count(*)::int as n from tagifi_order_links where kind = 'courier' and order_id = $1", [id]))[0].n, 1)
  assert.equal((await rows("select count(*)::int as n from tagifi_order_links where kind = 'courier' and ref = $1", [courier]))[0].n, 0, 'the token itself is not an index key')
  let v = booked.json.order as View
  for (let i = 0; i < 6 && v.state !== 'at_door'; i++) v = (await api('advance', { token: seller.token, body: { id } })).json.order as View
  assert.equal(v.state, 'at_door')
  assert.equal((await api('courier', { courier })).json.label, 'Waiting for payment')
  assert.equal((await api('courier', { courier: 'x'.repeat(32) })).json.code, 'BAD_COURIER_TOKEN')

  // paid on chain: the next courier read records it; then the hand-over with the PIN
  await buyOnChain(item, seller.key, buyer.key, (armed.json.order as View).armed!.createdTs + 30)
  const cv = await api('courier', { courier })
  assert.deepEqual([cv.json.label, cv.json.paid], ['PAID - hand over', true])
  const pv = (await api('get', { token: buyer.token, query: `&id=${id}` })).json.order as View
  assert.deepEqual([pv.state, pv.payment?.method, pv.payment?.record], ['completed', 'usdc', xferPda(item, 1).toBase58()])
  const ho = await api('handover', { courier, body: { pin: pv.pin } })
  assert.deepEqual([ho.json.label, ho.json.state], ['Delivered', 'delivered'])
  const done = (await rows('select state, version, body from tagifi_orders where id = $1', [id]))[0]
  assert.equal(done.state, 'delivered')
  assert.ok((done.version as number) > 5, 'every change bumped the version')
  assert.deepEqual((done.body as { history: Array<{ to: string }> }).history.map((h) => h.to), ['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed', 'delivered'])
  assert.deepEqual(
    (await rows("select kind from tagifi_order_links where order_id = $1 and kind in ('item', 'sale')", [id])),
    [],
    'a closed order no longer holds the item or the sale',
  )
})

test('orders: compare-and-set on the version; an unarmed order expires and frees the item; a lock without its order holds; retention', async () => {
  const seller = await person('S7', '0777000001')
  const buyer = await person('B7', '0777000002')
  const next = await person('B8', '0777000003')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff } })).json.order as View).id

  // a stale revision loses; concurrent mutations both land, one after the other
  const r = db.repos().orders
  const stale = (await r.load(id))!
  assert.equal(await r.replace(stale, { ...stale.value, reason: 'first' }, orders.ORDER_TTL), true)
  assert.equal(await r.replace(stale, { ...stale.value, reason: 'second' }, orders.ORDER_TTL), false)
  await Promise.all([orders.mutate(id, (o) => ((o.dropoff = { ...o.dropoff, notes: 'gate A' }), o)), orders.mutate(id, (o) => ((o.reason = 'both'), o))])
  const both = await orders.loadOrder(id)
  assert.deepEqual([both.dropoff.notes, both.reason], ['gate A', 'both'])

  // not armed within 24 h: the next order of the item cancels it and takes the lock over
  assert.equal((await api('create', { token: next.token, body: { item: item.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
  await orders.mutate(id, (o) => ((o.createdAt = Date.now() - orders.CREATED_TIMEOUT_MS - 1000), o))
  const took = await api('create', { token: next.token, body: { item: item.toBase58(), dropoff } })
  assert.equal(took.status, 200, JSON.stringify(took.json))
  const old = await orders.loadOrder(id)
  assert.deepEqual([old.state, old.reason], ['cancelled', 'The seller did not arm the sale in time'])
  assert.equal(await r.links.get('item', item.toBase58()), (took.json.order as View).id)

  // a lock whose order is not written yet (a create in progress) keeps others out
  const item2 = await listedItem(seller.key)
  assert.equal(await r.links.claim('item', item2.toBase58(), 'ord_inprogress0000', 60), true)
  assert.equal(await r.links.claim('item', item2.toBase58(), 'ord_other000000000', 60), false)
  assert.equal((await api('create', { token: buyer.token, body: { item: item2.toBase58(), dropoff } })).json.code, 'ORDER_ACTIVE')
  // an expired lock is free again; swap moves only from the expected order
  await pool.query("update tagifi_order_links set expires_at = $1 where kind = 'item' and ref = $2", [new Date(Date.now() - 1000), item2.toBase58()])
  assert.equal(await r.links.get('item', item2.toBase58()), null)
  assert.equal(await r.links.swap('item', item2.toBase58(), 'ord_inprogress0000', 'ord_x0000000000000', 60), false)
  assert.equal(await r.links.swap('item', item2.toBase58(), null, 'ord_x0000000000000', 60), true)
  assert.equal(await r.links.swap('item', item2.toBase58(), 'ord_x0000000000000', 'ord_y0000000000000', 60), true)
  await r.links.release('item', item2.toBase58(), 'ord_x0000000000000')
  assert.equal(await r.links.get('item', item2.toBase58()), 'ord_y0000000000000', 'release only by the order that holds it')

  // orders are kept 14 days: past that they are not read, listed or changed
  const keep = ((await rows('select expires_at from tagifi_orders where id = $1', [id]))[0].expires_at as Date).getTime() - Date.now()
  assert.ok(keep > 13 * 86400_000 && keep <= orders.ORDER_TTL * 1000)
  await pool.query('update tagifi_orders set expires_at = $1 where id = $2', [new Date(Date.now() - 1000), id])
  await assert.rejects(orders.loadOrder(id), code('NO_ORDER', 404))
  await assert.rejects(orders.mutate(id, (o) => o), code('NO_ORDER', 404))
  assert.ok(!((await api('list', { token: buyer.token })).json.orders as View[]).some((o) => o.id === id))
})

test('a database outage answers 503 DB_UNAVAILABLE with no detail; the order and profile calls recover with it', async () => {
  const p = await person('Outage', '0733000001')
  const down = {
    query: async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:6543 (aws-0-secret-host)'), { code: 'ECONNREFUSED' })
    },
    connect: async () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    },
    end: async () => {},
  }
  db.useDbForTests(down as never)
  try {
    const r = await acct('me', { token: p.token })
    assert.deepEqual([r.status, r.json.code], [503, 'DB_UNAVAILABLE'])
    assert.ok(!r.text.includes('10.1.2.3') && !r.text.includes('secret-host'))
    assert.equal((await api('list', { token: p.token })).status, 503)
  } finally {
    db.useDbForTests(pool)
  }
  assert.equal((await acct('me', { token: p.token })).status, 200)
})
