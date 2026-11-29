// The Postgres repositories against inputs and failures PostgreSQL treats differently from pg-mem and Redis: jsonb
// refuses unpaired UTF-16 surrogates (22P02) and text refuses NUL (22021), so the pool below refuses them the same
// way. A text cut by a length limit keeps emoji whole and stores; a failed order insert frees its item lock; a failed
// booking cancels its delivery and can be retried; the KV copy skips a refused record and goes on; an admin decision
// is bound to the version reviewed; an outage says "try again" (DB_UNAVAILABLE).
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'
import { callHandler, pgMemPool, testPrivy, testWallet } from './_support.js'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'db-hardening-test-app'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
process.env.PRIVY_APP_ID = APP_ID
process.env.ORDER_SYNC_SECS = '0'
for (const k of [
  'POSTGRES_URL', 'POSTGRES_CA_PEM', 'PAYMENTS_MPESA', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'DELIVERY_PROVIDER',
  'MESSAGING_PROVIDER', 'PAYOUT_PROVIDER', 'KYB_PROVIDER', 'HALISI_ENABLE_SIM', 'HALISI_ADMIN_WALLETS', 'VERCEL', 'NODE_ENV',
])
  delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

// ---- a pg-mem pool that refuses what PostgreSQL refuses, and fails on demand ----
const inner = await pgMemPool()
// an unpaired surrogate escape in JSON text (JSON.stringify writes lone surrogates as \udXXX)
const LONE_ESCAPE = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i
const pgError = (code: string, message: string) => Object.assign(new Error(message), { code })
const failures: Array<{ when: (sql: string, values: unknown[]) => boolean; code: string }> = []
const strict = (sql: string, values: unknown[] = []) => {
  for (const v of values) {
    if (typeof v !== 'string') continue
    if (v.includes('\u0000')) throw pgError('22021', 'invalid byte sequence for encoding "UTF8": 0x00')
    if (/::jsonb/.test(sql) && LONE_ESCAPE.test(v)) throw pgError('22P02', 'invalid input syntax for type json')
  }
  const i = failures.findIndex((f) => f.when(sql, values))
  if (i >= 0) {
    const [f] = failures.splice(i, 1)
    throw pgError(f.code, f.code === '08006' ? 'connection terminated unexpectedly' : 'refused')
  }
}
const pool = {
  async query(sql: string, values?: unknown[]) {
    strict(sql, values)
    return inner.query(sql, values)
  },
  async connect() {
    const c = await inner.connect()
    return {
      query: async (sql: string, values?: unknown[]) => (strict(sql, values), c.query(sql, values)),
      release: (e?: Error) => c.release(e),
    }
  },
  end: () => inner.end(),
}
/** The next query matching `when` fails with SQLSTATE `code` (08006: the connection dropped). */
const failOnce = (when: RegExp | ((sql: string, values: unknown[]) => boolean), code = '08006') =>
  failures.push({ when: typeof when === 'function' ? when : (sql) => when.test(sql), code })

const db = await import('../api/_lib/db/index.js')
db.useDbForTests(pool as never)

const { jsonParam, pgString, unavailable } = await import('../api/_lib/db/pg.js')
const { copyKvToPostgres } = await import('../api/_lib/db/copy.js')
const auth = await import('../api/_lib/auth.js')
const accounts = await import('../api/_lib/account.js')
const orders = await import('../api/_lib/orders.js')
const biz = await import('../api/_lib/biz.js')
const client = await import('../src/lib/api.js')
const { default: ordersHandler } = await import('../api/orders.js')
const { default: bizHandler } = await import('../api/biz.js')
const { itemPda, salePda } = await import('../api/_lib/chain.js')
const { SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { getStore } = await import('../api/_lib/store.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
type Key = InstanceType<typeof PublicKey>
type KvSource = import('../api/_lib/db/copy.js').KvSource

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
const now = () => Math.floor(Date.now() / 1000)
const rows = async (sql: string, values: unknown[] = []) => (await inner.query(sql, values)).rows
const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)
const api = (op: string, o: { token: string; body?: unknown }) =>
  callHandler(ordersHandler, { url: `/api/orders?op=${op}`, method: o.body !== undefined ? 'POST' : 'GET', body: o.body, headers: { authorization: `Bearer ${o.token}` } })

async function person(name: string, phone: string) {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  await accounts.registerAccount(user, { displayName: name, phone, roles: ['buyer', 'seller'], wallet: w.address, consent: true })
  return { ...w, user, key: new PublicKey(w.address), token: privy.token(user.userId) }
}
async function setSale(item: Key, o: { seller: Key; windowSecs?: number; reserved?: Key; createdTs?: number }) {
  chain.set(
    salePda(item).toBase58(),
    await coder.encode('Sale', {
      item, seller: o.seller, price_usdc: new BN(5_000_000), price_kes: new BN(0), created_ts: new BN(o.createdTs ?? now() - 600), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}
async function listedItem(seller: Key) {
  const item = itemPda(nacl.randomBytes(32))
  chain.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(item.toBuffer()), issuer: PublicKey.unique(), owner: seller, status: { Active: {} }, name: 'Tecno Spark 20', category: 'phone',
      serial_hash: Array(32).fill(0), last_counter: 3, transfer_count: 1, registered_ts: new BN(1), stolen_ts: new BN(0), stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
  await setSale(item, { seller })
  return item
}
const lockOf = async (item: Key) => (await rows("select order_id from tagifi_order_links where kind = 'item' and ref = $1", [item.toBase58()]))[0]?.order_id as string | undefined

test('pgString / jsonParam: a lone surrogate becomes U+FFFD, NUL is dropped, pairs and other text stay', () => {
  assert.equal(pgString('a\ud83c'), 'a�')
  assert.equal(pgString('\udc00b'), '�b')
  assert.equal(pgString('🏠 \u0000ok'), '🏠 ok')
  assert.equal(pgString('Nairobi'), 'Nairobi')
  const j = jsonParam({ address: `${'a'.repeat(3)}\ud83c`, name: 'Wanjiru 🌍', n: 3, nested: [{ x: '\ud800\u0000' }] })
  assert.ok(!LONE_ESCAPE.test(j), j)
  assert.deepEqual(JSON.parse(j), { address: 'aaa�', name: 'Wanjiru 🌍', n: 3, nested: [{ x: '�' }] })
})

test('orders on Postgres: an emoji at a length limit or a raw lone surrogate stores; no item lock without its order', async () => {
  const seller = await person('Seller', '0722100001')
  const buyer = await person('Buyer', '0722100002')
  const other = await person('Other', '0722100003')
  // 199 characters and an emoji: the 200-character limit cuts by code point (the emoji stays whole)
  const a = await listedItem(seller.key)
  const address = `${'a'.repeat(199)}🏠`
  const r1 = await api('create', { token: buyer.token, body: { item: a.toBase58(), dropoff: { address } } })
  assert.equal(r1.status, 200, JSON.stringify(r1.json))
  const id1 = (r1.json.order as { id: string }).id
  assert.equal((await orders.loadOrder(id1)).dropoff.address, address)
  assert.equal(await lockOf(a), id1)
  // a raw "\ud800" in the JSON body: stored as U+FFFD
  const b = await listedItem(seller.key)
  const r2 = await api('create', { token: other.token, body: { item: b.toBase58(), dropoff: { address: 'Ngong Rd \ud800 gate', name: 'X\udc00' } } })
  assert.equal(r2.status, 200, JSON.stringify(r2.json))
  const o2 = await orders.loadOrder((r2.json.order as { id: string }).id)
  assert.deepEqual([o2.dropoff.address, o2.dropoff.name], ['Ngong Rd � gate', 'X�'])
  // the parser cuts by code point too (60 for a name)
  assert.equal(orders.parsePlace({ address: 'Two Rivers', phone: '0722100009', name: `${'n'.repeat(59)}🌍x` }).name, `${'n'.repeat(59)}🌍`)
  // a cancel reason and a display name with a lone surrogate store too
  const cancelled = await api('cancel', { token: other.token, body: { id: o2.id, reason: `${'r'.repeat(119)}\ud83c` } })
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.json))
  await accounts.updateAccount(buyer.user, { displayName: 'Amina \ud83c' })
  assert.ok(!/[\ud800-\udfff]/.test((await accounts.getAccount(buyer.user.userId))?.displayName ?? '\ud800'), 'stored without the lone surrogate')

  // the insert fails (the connection drops): the lock is freed, the next buyer can order the item
  const c = await listedItem(seller.key)
  failOnce(/insert into tagifi_orders/)
  const failed = await api('create', { token: buyer.token, body: { item: c.toBase58(), dropoff: { address: 'Westlands' } } })
  assert.deepEqual([failed.status, failed.json.code], [503, 'DB_UNAVAILABLE'])
  assert.equal(await lockOf(c), undefined, 'no lock pointing at an order that does not exist')
  const next = await api('create', { token: other.token, body: { item: c.toBase58(), dropoff: { address: 'Westlands' } } })
  assert.equal(next.status, 200, JSON.stringify(next.json))
  assert.equal(await lockOf(c), (next.json.order as { id: string }).id)
})

test('book on Postgres: a booking the order could not record is cancelled at the provider and can be retried once', async () => {
  const seller = await person('Booker', '0733100001')
  const buyer = await person('Receiver', '0733100002')
  const item = await listedItem(seller.key)
  const id = ((await api('create', { token: buyer.token, body: { item: item.toBase58(), dropoff: { address: 'Kilimani' } } })).json.order as { id: string }).id
  await setSale(item, { seller: seller.key, reserved: buyer.key, windowSecs: DELIVERY_WINDOW_SECS, createdTs: now() - 60 })
  assert.equal((await api('arm', { token: seller.token, body: { id } })).status, 200)

  const mem = (globalThis as unknown as { __halisiMem: Map<string, { v: string }> }).__halisiMem
  const deliveries = () => [...mem.entries()].filter(([k]) => k.startsWith('dlv-mock:')).map(([, e]) => JSON.parse(e.v) as { id: string; orderId?: string; final?: { status: string } })
  const before = new Set(deliveries().map((d) => d.id))
  // the order update fails after the courier was booked at the provider
  failOnce((sql, values) => /update tagifi_orders set body/.test(sql) && values[0] === id)
  const failed = await api('book', { token: seller.token, body: { id, pickup: { address: 'The Hub Karen' } } })
  assert.deepEqual([failed.status, failed.json.code], [503, 'DB_UNAVAILABLE'])
  const made = deliveries().filter((d) => !before.has(d.id))
  assert.equal(made.length, 1)
  assert.equal(made[0].final?.status, 'canceled', 'the unrecorded delivery is cancelled at the provider')
  assert.equal((await orders.loadOrder(id)).state, 'armed')
  assert.equal(await getStore().get(`order-book:${id}`), null, 'the booking mutex is freed')
  assert.deepEqual(await rows("select kind from tagifi_order_links where order_id = $1 and kind in ('courier', 'dlv')", [id]), [])

  // the retry books exactly one live delivery
  const ok = await api('book', { token: seller.token, body: { id, pickup: { address: 'The Hub Karen' } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  const live = deliveries().filter((d) => !before.has(d.id) && !d.final)
  assert.equal(live.length, 1)
  assert.equal((await orders.loadOrder(id)).delivery?.ref, live[0].id)
})

test('KV to Postgres copy: a record Postgres refuses is counted and skipped, the rest (and the links) still copy', async () => {
  const kv = new Map<string, unknown>()
  const order = (id: string, extra: Record<string, unknown> = {}) => ({
    id, state: 'created', item: `Item${id}`, sale: `Sale${id}`, buyer: 'B', buyerUserId: 'did:privy:b', seller: 'S', itemName: 'Lamp', priceKes: 0, priceUsdc: '1',
    dropoff: { address: 'Karen' }, createdAt: Date.now(), updatedAt: Date.now(), history: [], ...extra,
  })
  kv.set('order:ord_copyaaaaaaaa', order('ord_copyaaaaaaaa'))
  // stored by the KV-mode API before the fix: an emoji cut in half (the cause), copied as U+FFFD now
  kv.set('order:ord_copybbbbbbbb', order('ord_copybbbbbbbb', { dropoff: { address: `${'a'.repeat(199)}\ud83c` } }))
  kv.set('order:ord_copycccccccc', order('ord_copycccccccc'))
  kv.set('order:ord_copydddddddd', order('ord_copydddddddd'))
  kv.set('order-courier:abc', 'ord_copyaaaaaaaa')
  const src: KvSource = {
    async *keys(pattern) {
      const re = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`)
      for (const k of kv.keys()) if (re.test(k)) yield k
    },
    get: async (k) => kv.get(k) ?? null,
    pttl: async (k) => (kv.has(k) ? 3600_000 : undefined),
  }
  // any other refusal of one record (here a check the data breaks): skipped, counted with its SQLSTATE
  failOnce((sql, values) => /insert into tagifi_orders/.test(sql) && values[0] === 'ord_copycccccccc', '23514')
  const report = await copyKvToPostgres(src, pool as never, { apply: true, pgMem: true })
  assert.deepEqual([report.orders.written, report.orders.failed, report.orders.failedCodes], [3, 1, { '23514': 1 }])
  assert.equal(report.order_links.written, 1, 'links after the refused record are copied')
  const stored = (await rows("select id, body from tagifi_orders where id like 'ord_copy%' order by id")).map((r) => r.id)
  assert.deepEqual(stored, ['ord_copyaaaaaaaa', 'ord_copybbbbbbbb', 'ord_copydddddddd'])
  // a lost connection still stops the copy (the operator reruns it)
  failOnce(/select updated_at from tagifi_orders/)
  await assert.rejects(copyKvToPostgres(src, pool as never, { apply: true, pgMem: true }), (e: { code?: string }) => e.code === '08006')
})

test('business review on Postgres: the admin signs the version read; a re-application since is refused, not approved', async () => {
  const admin = testWallet(base58Encode)
  process.env.HALISI_ADMIN_WALLETS = admin.address
  let n = 0
  const sign = (target: string) => {
    const ts = Date.now() + n++
    return { wallet: admin.address, ts, signature: admin.signText(auth.adminProofMessage('biz-review', admin.address, ts, target)) }
  }
  try {
    const shop = await person('Duka', '0712000777')
    const seen = await biz.applyBusiness(shop.user, { consent: true, companyName: 'Duka Ltd', registrationNumber: 'CPR/2012/123456', contact: { name: 'Amina' }, issuerWallet: shop.address })
    // the applicant re-applies with another company while the admin reviews the first
    await new Promise((r) => setTimeout(r, 2))
    const changed = await biz.applyBusiness(shop.user, { consent: true, companyName: 'Totally Different Co', registrationNumber: 'CPR/2012/123457', contact: { name: 'Amina' }, issuerWallet: shop.address })
    assert.notEqual(changed.updatedAt, seen.updatedAt)
    const target = client.bizReviewTarget(seen.id, 'approve', seen.updatedAt)
    assert.equal(target, biz.reviewTarget(seen.id, 'approve', seen.updatedAt), 'the client signs what the API checks')
    await assert.rejects(biz.reviewApplication({ id: seen.id, decision: 'approve', updatedAt: seen.updatedAt, note: 'checked Duka Ltd', admin: sign(target) }), code('BIZ_CHANGED', 409))
    assert.equal((await biz.bizStatus(shop.user))?.status, 'pending_review')
    assert.equal(await biz.publicBusiness(shop.address), null, 'no badge for what nobody reviewed')
    // a proof for one version does not cover another
    await assert.rejects(biz.reviewApplication({ id: seen.id, decision: 'approve', updatedAt: changed.updatedAt, admin: sign(target) }), code('BAD_ADMIN_PROOF', 401))
    const ok = await biz.reviewApplication({ id: seen.id, decision: 'approve', updatedAt: changed.updatedAt, admin: sign(client.bizReviewTarget(seen.id, 'approve', changed.updatedAt)) })
    assert.deepEqual([ok.status, ok.companyName], ['approved', 'Totally Different Co'])
  } finally {
    delete process.env.HALISI_ADMIN_WALLETS
  }
})

test('NUL in a value that reaches SQL: the public badge answers business null, a query answers 400, never a 500', async () => {
  for (const wallet of ['%00', '%00abc', 'abc%00', 'x'.repeat(10)]) {
    const r = await callHandler(bizHandler, { url: `/api/biz?op=public&wallet=${wallet}` })
    assert.deepEqual([r.status, r.json.business], [200, null], wallet)
  }
  assert.equal(await biz.publicBusiness('\u0000'), null)
  await assert.rejects(db.repos().biz.byApprovedWallet('W\u0000'), code('BAD_REQUEST', 400))
  await assert.rejects(db.repos().profiles.get('did:privy:\u0000'), code('BAD_REQUEST', 400))
})

test('an outage, a timeout or a full pool answers 503 DB_UNAVAILABLE (try again); wrong settings 503 MISCONFIGURED', () => {
  const as = (err: unknown) => {
    try {
      unavailable(err)
    } catch (e) {
      return [(e as { status?: number }).status, (e as { code?: string }).code]
    }
  }
  for (const c of ['ECONNREFUSED', '08006', '57P01', '53300', '57014', 'DB_TIMEOUT', 'ECONNRESET']) assert.deepEqual(as({ code: c, message: 'x' }), [503, 'DB_UNAVAILABLE'], c)
  for (const c of ['DB_CONFIG', '28P01', '3D000', 'DB_MIGRATION']) assert.deepEqual(as({ code: c, message: 'x' }), [503, 'MISCONFIGURED'], c)
  // a query the server refused is a bug, not an outage: rethrown as it is (a 500)
  assert.deepEqual(as({ code: '22P02', message: 'x' }), [undefined, '22P02'])
})
