// The one-off copy from the Redis store to Postgres (app/api/_lib/db/copy.ts, run by scripts/migrate-kv-to-postgres.ts):
// records written by the API on the store read back the same through the Postgres repositories; a dry run writes
// nothing; a second run writes nothing; a newer Postgres row is never overwritten; unique wallets; TTLs carry over.
import test from 'node:test'
import assert from 'node:assert/strict'
import { pgMemPool, testWallet } from './_support.js'

process.env.HALISI_OFFLINE = '1'
for (const k of ['POSTGRES_URL', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'VERCEL', 'NODE_ENV']) delete process.env[k]

const { base58Encode } = await import('../api/_lib/util.js')
const db = await import('../api/_lib/db/index.js')
const { copyKvToPostgres } = await import('../api/_lib/db/copy.js')
const accounts = await import('../api/_lib/account.js')
const biz = await import('../api/_lib/biz.js')
const orders = await import('../api/_lib/orders.js')
const { getStore } = await import('../api/_lib/store.js')
type KvSource = import('../api/_lib/db/copy.js').KvSource
type Order = import('../api/_lib/orders.js').Order
type BizApplication = import('../shared/api-contract.js').BizApplication

/** The in-memory store as the script's Upstash reader sees it (SCAN MATCH, GET, PTTL). */
const memorySource = (): KvSource => {
  const m = (globalThis as unknown as { __halisiMem: Map<string, { v: string; exp?: number }> }).__halisiMem
  const live = (k: string) => {
    const e = m.get(k)
    return e && !(e.exp && e.exp < Date.now()) ? e : undefined
  }
  return {
    async *keys(pattern) {
      const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
      for (const k of [...m.keys()]) if (re.test(k) && live(k)) yield k
    },
    get: async (k) => (live(k) ? (JSON.parse(live(k)!.v) as unknown) : null),
    pttl: async (k) => {
      const e = live(k)
      return !e ? undefined : e.exp ? e.exp - Date.now() : null
    },
  }
}

const person = async (name: string) => {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  await accounts.registerAccount(user, { displayName: name, phone: '0712345678', roles: ['buyer', 'seller'], wallet: w.address, consent: true })
  return { ...w, user }
}

test('copy: what the API wrote to the store reads the same from Postgres; dry run, second run and newer rows write nothing', async () => {
  assert.equal(db.dbKind(), 'kv')
  // ---- written by the API on the store (KV repositories) ----
  const seller = await person('Akinyi')
  const buyer = await person('Kamau')
  const t = Date.now()
  const app: BizApplication = {
    id: 'biz_copytest01', companyName: 'Akinyi Traders', registrationNumber: 'CPR/2020/111111', registrationType: 'CPR', contact: { name: 'Akinyi', phone: '+254712345678' },
    issuerWallet: seller.address, status: 'pending_review', kyb: { status: 'verified', provider: 'mock', checkedAt: t } as BizApplication['kyb'], consentAt: t, createdAt: t, updatedAt: t,
  }
  const kv = db.repos()
  await kv.biz.put(seller.user.userId, app, null, 3600)
  const found = (await kv.biz.byId(app.id))!
  await kv.biz.decide(seller.user.userId, found.app, { ...app, status: 'approved', review: { decision: 'approve', by: 'admin', at: t + 1 }, updatedAt: t + 1 }, 7200)
  const o: Order = {
    id: 'ord_copytest000001', state: 'created', item: 'Item1111111111111111111111111111111111111111', sale: 'Sale111111111111111111111111111111111111111', itemName: 'Phone',
    seller: seller.address, buyer: buyer.address, buyerUserId: buyer.user.userId, priceKes: 0, priceUsdc: '5000000', dropoff: { address: 'Two Rivers', phone: '+254712345678' },
    createdAt: t, updatedAt: t, history: [{ from: null, to: 'created', at: t, by: 'buyer' }],
  }
  await kv.orders.insert(o, orders.ORDER_TTL)
  await kv.orders.links.claim('item', o.item, o.id, 3 * 86400)
  await kv.orders.links.set('sale', o.sale, o.id, 3 * 86400)
  await kv.orders.links.set('courier', 'abc123', o.id, orders.ORDER_TTL)
  await getStore().set('acct:did:privy:junk', { not: 'an account' }, 60)
  await getStore().set('order-item:Item2', 'not-an-order-id', 60)
  const before = await kv.profiles.get(buyer.user.userId)

  // ---- dry run: counts, nothing written (no database needed) ----
  const dry = await copyKvToPostgres(memorySource(), null, { apply: false })
  assert.deepEqual(
    Object.fromEntries(Object.entries(dry).map(([k, c]) => [k, [c.found, c.valid, c.invalid, c.written]])),
    { profiles: [3, 2, 1, 0], biz_applications: [1, 1, 0, 0], orders: [1, 1, 0, 0], order_links: [4, 3, 1, 0] },
  )

  // ---- apply ----
  const pool = await pgMemPool()
  const first = await copyKvToPostgres(memorySource(), pool, { apply: true, pgMem: true })
  assert.deepEqual([first.profiles.written, first.biz_applications.written, first.orders.written, first.order_links.written], [2, 1, 1, 3])
  const exp = (await pool.query('select expires_at from tagifi_orders where id = $1', [o.id])).rows[0].expires_at as Date
  assert.ok(Math.abs(exp.getTime() - (t + orders.ORDER_TTL * 1000)) < 5000, 'the remaining TTL carries over')

  db.useDbForTests(pool)
  try {
    assert.equal(db.dbKind(), 'postgres')
    assert.deepEqual(await accounts.getAccount(buyer.user.userId), { ...before, whatsappOptIn: false })
    assert.equal((await accounts.accountByWallet(seller.address))?.userId, seller.user.userId)
    assert.deepEqual(await biz.publicBusiness(seller.address), { companyName: 'Akinyi Traders', issuerWallet: seller.address, approvedAt: t + 1 })
    assert.deepEqual(await orders.loadOrder(o.id), o)
    assert.deepEqual([await db.repos().orders.links.get('item', o.item), await db.repos().orders.links.get('courier', 'abc123')], [o.id, o.id])
    assert.deepEqual((await db.repos().orders.byBuyer(buyer.user.userId, 10)).map((x) => x.id), [o.id])
    assert.deepEqual((await db.repos().orders.bySeller(seller.address, 10)).map((x) => x.id), [o.id])
    // the API moves on in Postgres: the copy never takes it back
    await orders.mutate(o.id, (x) => ((x.reason = 'changed in Postgres'), (x.updatedAt = Date.now() + 1000), x))
  } finally {
    db.useDbForTests(null)
  }

  const second = await copyKvToPostgres(memorySource(), pool, { apply: true, pgMem: true })
  assert.deepEqual(
    Object.values(second).map((c) => [c.written, c.kept]),
    [[0, 2], [0, 1], [0, 1], [0, 3]],
    'a second run writes nothing',
  )
  assert.equal(((await pool.query('select body from tagifi_orders where id = $1', [o.id])).rows[0].body as Order).reason, 'changed in Postgres')

  // newer in the store (written there after the first copy): copied again
  await accounts.updateAccount(buyer.user, { displayName: 'Kamau N' }, Date.now() + 5000)
  const third = await copyKvToPostgres(memorySource(), pool, { apply: true, pgMem: true })
  assert.deepEqual([third.profiles.written, third.profiles.kept], [1, 1])
  assert.equal(((await pool.query('select body from tagifi_profiles where user_id = $1', [buyer.user.userId])).rows[0].body as { displayName: string }).displayName, 'Kamau N')

  // a store profile whose wallet Postgres gives to someone else: refused by the unique wallet index, counted
  await pool.query("update tagifi_profiles set user_id = 'did:privy:someone-else' where user_id = $1", [seller.user.userId])
  const fourth = await copyKvToPostgres(memorySource(), pool, { apply: true, pgMem: true })
  assert.equal(fourth.profiles.conflicts, 1)
})
