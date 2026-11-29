// WhatsApp click-to-chat between buyers and sellers (wa.me links), against a stubbed Solana RPC: the profile's
// whatsappOptIn (default false), who may get a link (a signed-in buyer looking at a listed item; the buyer, seller or
// courier of an order), the same answer for "no profile" and "not opted in" (no enumeration), rate limits, the number
// only inside the link, and nothing personal in the logs.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'
import { callHandler, testPrivy, testWallet } from './_support.js'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'contact-test-app'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
process.env.PRIVY_APP_ID = APP_ID
process.env.ORDER_SYNC_SECS = '0'
process.env.HALISI_APP_URL = 'https://tagifi.example'
for (const k of ['PAYMENTS_MPESA', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'DELIVERY_PROVIDER', 'MESSAGING_PROVIDER', 'HALISI_ENABLE_SIM', 'VERCEL', 'NODE_ENV'])
  delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const auth = await import('../api/_lib/auth.js')
const accounts = await import('../api/_lib/account.js')
const { CONTACT_USER_LIMIT, waLink } = await import('../api/_lib/contact.js')
const { default: accountHandler } = await import('../api/account.js')
const { default: ordersHandler } = await import('../api/orders.js')
const { itemPda, salePda } = await import('../api/_lib/chain.js')
const { DELIVERY_WINDOW_SECS, SALE_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { getStore } = await import('../api/_lib/store.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
type Key = InstanceType<typeof PublicKey>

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

async function person(name: string, phone: string, whatsappOptIn?: boolean) {
  const w = testWallet(base58Encode)
  const user = { userId: `did:privy:${name}-${Math.random().toString(36).slice(2, 8)}`, linkedWallets: [w.address] }
  await accounts.registerAccount(user, { displayName: name, phone, roles: ['buyer', 'seller'], wallet: w.address, consent: true, whatsappOptIn })
  return { ...w, user, key: new PublicKey(w.address), token: privy.token(user.userId) }
}
/** A wallet without any TagiFi profile. */
const stranger = () => new PublicKey(testWallet(base58Encode).address)

async function listed(seller: Key, o: { name?: string; reserved?: Key; windowSecs?: number } = {}) {
  const item = itemPda(nacl.randomBytes(32))
  chain.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(item.toBuffer()), issuer: PublicKey.unique(), owner: seller, status: { Active: {} }, name: o.name ?? 'Infinix Hot 40',
      category: 'phone', serial_hash: Array(32).fill(0), last_counter: 3, transfer_count: 1, registered_ts: new BN(1), stolen_ts: new BN(0),
      stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
  await list(item, seller, o)
  return item
}
async function list(item: Key, seller: Key, o: { reserved?: Key; windowSecs?: number } = {}) {
  chain.set(
    salePda(item).toBase58(),
    await coder.encode('Sale', {
      item, seller, price_usdc: new BN(5_000_000), price_kes: new BN(0), created_ts: new BN(now()), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}

const acct = (op: string, o: { token?: string; body?: unknown; query?: string; ip?: string } = {}) =>
  callHandler(accountHandler, { url: `/api/account?op=${op}${o.query ?? ''}`, body: o.body, ip: o.ip, headers: o.token ? { authorization: `Bearer ${o.token}` } : {} })
const ord = (op: string, o: { token?: string; body?: unknown; query?: string; courier?: string } = {}) =>
  callHandler(ordersHandler, {
    url: `/api/orders?op=${op}${o.query ?? ''}`,
    body: o.body,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.courier ? { 'x-courier-token': o.courier } : {}) },
  })
const contact = (token: string | undefined, item: Key | string) => acct('contact', { token, query: `&item=${typeof item === 'string' ? item : item.toBase58()}` })

test('profile: whatsappOptIn defaults to false, is a boolean, survives a re-registration that leaves it out, and old profiles read false', async () => {
  const p = await person('Achieng', '0712000001')
  const me = await acct('me', { token: p.token })
  assert.equal((me.json.account as { whatsappOptIn: boolean }).whatsappOptIn, false)
  const bad = await acct('update', { token: p.token, body: { whatsappOptIn: 'yes' } })
  assert.deepEqual([bad.status, bad.json.code], [400, 'BAD_REQUEST'])
  const on = await acct('update', { token: p.token, body: { whatsappOptIn: true } })
  assert.equal((on.json.account as { whatsappOptIn: boolean }).whatsappOptIn, true)
  await accounts.registerAccount(p.user, { displayName: 'Achieng O.', phone: '0712000001', roles: ['seller'], wallet: p.address, consent: true })
  assert.equal((await accounts.getAccount(p.user.userId))?.whatsappOptIn, true, 'kept when the field is left out')
  await accounts.registerAccount(p.user, { displayName: 'Achieng O.', phone: '0712000001', roles: ['seller'], wallet: p.address, consent: true, whatsappOptIn: false })
  assert.equal((await accounts.getAccount(p.user.userId))?.whatsappOptIn, false)
  // a profile stored before the field existed
  const stored = (await getStore().get<Record<string, unknown>>(accounts.accountKey(p.user.userId)))!
  delete stored.whatsappOptIn
  await getStore().set(accounts.accountKey(p.user.userId), stored)
  assert.equal((await accounts.getAccount(p.user.userId))?.whatsappOptIn, false)
  assert.equal((await accounts.accountByWallet(p.address))?.whatsappOptIn, false)
})

test('item contact: a signed-in buyer gets a wa.me link to an opted-in seller, with the item name and the TagiFi item link', async () => {
  const seller = await person('Wanjiku', '0722333444', true)
  const buyer = await person('Kamau', '0733444555')
  const item = await listed(seller.key, { name: 'Tecno Camon 30' })
  const r = await contact(buyer.token, item)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const c = r.json as { available: boolean; url: string; text: string; name: string; with: string }
  assert.deepEqual([c.available, c.name, c.with], [true, 'Wanjiku', 'seller'])
  const u = new URL(c.url)
  assert.deepEqual([u.origin, u.pathname], ['https://wa.me', '/254722333444'])
  assert.equal(u.searchParams.get('text'), c.text)
  assert.ok(c.text.includes('Tecno Camon 30'), c.text)
  assert.ok(c.text.includes(`https://tagifi.example/#/item?a=${item.toBase58()}`), c.text)
  // the number only inside the link
  const withoutUrl = JSON.stringify({ ...r.json, url: undefined })
  assert.ok(!/254722333444|0722333444|722333444/.test(withoutUrl), withoutUrl)
  assert.ok(!('phone' in r.json))
  assert.equal(waLink('+254722333444', 'a b&c'), 'https://wa.me/254722333444?text=a%20b%26c')
})

test('item contact: no profile and not opted in look the same (no enumeration); public chain facts and the caller are checked', async () => {
  const buyer = await person('Njeri', '0733000111')
  const shy = await person('Shy', '0722000111', false)
  const shyItem = await listed(shy.key)
  const ghostItem = await listed(stranger())
  const a = await contact(buyer.token, shyItem)
  const b = await contact(buyer.token, ghostItem)
  assert.deepEqual([a.status, b.status], [200, 200])
  assert.deepEqual(a.json, { ok: true, available: false })
  assert.deepEqual(b.json, a.json, 'a wallet without a profile answers exactly like one that did not opt in')
  assert.deepEqual(b.text, a.text)
  // a profile without a usable phone looks the same too
  const noPhone = await person('NoPhone', '0722000999', true)
  const stored = (await getStore().get<Record<string, unknown>>(accounts.accountKey(noPhone.user.userId)))!
  await getStore().set(accounts.accountKey(noPhone.user.userId), { ...stored, phone: '' })
  assert.deepEqual((await contact(buyer.token, await listed(noPhone.key))).json, a.json)

  assert.equal((await contact(undefined, shyItem)).json.code, 'AUTH_REQUIRED')
  assert.equal((await contact(privy.token('did:privy:no-profile'), shyItem)).json.code, 'NO_ACCOUNT')
  assert.equal((await contact(buyer.token, 'not-a-key')).json.code, 'BAD_PUBKEY')
  assert.equal((await contact(buyer.token, itemPda(nacl.randomBytes(32)))).json.code, 'UNKNOWN_ITEM')
  const unlisted = await listed(shy.key)
  chain.delete(salePda(unlisted).toBase58())
  assert.equal((await contact(buyer.token, unlisted)).json.code, 'NO_SALE', 'only for listed items')
  const open = await person('Open', '0722000222', true)
  const own = await listed(open.key)
  assert.deepEqual([(await contact(open.token, own)).status, (await contact(open.token, own)).json.code], [409, 'OWN_ITEM'])
  assert.equal((await callHandler(accountHandler, { url: `/api/account?op=contact&item=${own.toBase58()}`, method: 'POST', body: {}, headers: { authorization: `Bearer ${buyer.token}` } })).json.code, 'METHOD')
})

test('item contact: rate limited per user (any IP) and per IP', async () => {
  const seller = await person('Busy', '0722555666', true)
  const item = await listed(seller.key)
  const scraper = await person('Scraper', '0733555666')
  for (let i = 0; i < CONTACT_USER_LIMIT.max; i++) assert.equal((await contact(scraper.token, item)).status, 200)
  const r = await contact(scraper.token, item)
  assert.deepEqual([r.status, r.json.code], [429, 'RATE_LIMITED'], 'per user, although every request came from a new IP')
  // two users behind one IP: each stays under the per-user limit, the IP does not
  const nat = [await person('NatA', '0733555777'), await person('NatB', '0733555778')]
  const statuses: number[] = []
  for (let i = 0; i < 61; i++) statuses.push((await acct('contact', { token: nat[i % 2].token, query: `&item=${item.toBase58()}`, ip: '10.9.9.9' })).status)
  assert.deepEqual([statuses.slice(0, 60).every((s) => s === 200), statuses[60]], [true, 429], 'per IP')
})

test('order contact: only the buyer, the seller and the courier link; each gets the other side when that side opted in', async () => {
  const seller = await person('Mwangi', '0722777888', true)
  const buyer = await person('Atieno', '0733777888', false)
  const item = await listed(seller.key, { name: 'Samsung A15' })
  const created = await ord('create', { token: buyer.token, body: { item: item.toBase58(), dropoff: { address: 'Kilimani, Nairobi' } } })
  assert.equal(created.status, 200, JSON.stringify(created.json))
  const id = (created.json.order as { id: string }).id
  const q = `&id=${id}`

  const toSeller = await ord('contact', { token: buyer.token, query: q })
  const c = toSeller.json as { available: boolean; url: string; text: string; with: string; name: string }
  assert.deepEqual([c.available, c.with, c.name, new URL(c.url).pathname], [true, 'seller', 'Mwangi', '/254722777888'])
  assert.ok(c.text.includes('Samsung A15') && c.text.includes(`/#/order?id=${id}`), c.text)
  assert.deepEqual((await ord('contact', { token: seller.token, query: q })).json, { ok: true, available: false }, 'the buyer did not opt in')
  await accounts.updateAccount(buyer.user, { whatsappOptIn: true })
  const toBuyer = (await ord('contact', { token: seller.token, query: q })).json as { available: boolean; url: string; with: string }
  assert.deepEqual([toBuyer.available, toBuyer.with, new URL(toBuyer.url).pathname], [true, 'buyer', '/254733777888'])

  const outsider = await person('Nosy', '0711999000', true)
  assert.deepEqual([(await ord('contact', { token: outsider.token, query: q })).status, (await ord('contact', { token: outsider.token, query: q })).json.code], [403, 'NOT_PARTY'])
  assert.equal((await ord('contact', { query: q })).json.code, 'AUTH_REQUIRED')
  assert.equal((await ord('contact', { courier: 'x'.repeat(32), query: q })).json.code, 'BAD_COURIER_TOKEN')

  // the courier: after the seller armed and booked a courier
  await list(item, seller.key, { reserved: buyer.key, windowSecs: DELIVERY_WINDOW_SECS })
  assert.equal((await ord('arm', { token: seller.token, body: { id } })).status, 200)
  const booked = await ord('book', { token: seller.token, body: { id, provider: 'manual', pickup: { address: 'Westlands, Nairobi' }, courier: { service: 'Bolt Send' } } })
  assert.equal(booked.status, 200, JSON.stringify(booked.json))
  const token = new URL((booked.json.order as { courierUrl: string }).courierUrl.replace('/#/', '/')).searchParams.get('t')!
  const cb = (await ord('contact', { courier: token })).json as { available: boolean; with: string; url: string; text: string }
  assert.deepEqual([cb.available, cb.with, new URL(cb.url).pathname], [true, 'buyer', '/254733777888'])
  assert.match(cb.text, /courier/)
  const cs = (await ord('contact', { courier: token, query: '&with=seller' })).json as { with: string; url: string }
  assert.deepEqual([cs.with, new URL(cs.url).pathname], ['seller', '/254722777888'])
  assert.equal((await ord('contact', { courier: token, query: '&with=admin' })).json.code, 'BAD_REQUEST')

  // a cancelled order has no contact any more
  const o2 = await ord('create', { token: outsider.token, body: { item: (await listed(seller.key)).toBase58(), dropoff: { address: 'Kileleshwa, Nairobi' } } })
  const id2 = (o2.json.order as { id: string }).id
  assert.equal((await ord('cancel', { token: outsider.token, body: { id: id2 } })).status, 200)
  assert.deepEqual((await ord('contact', { token: outsider.token, query: `&id=${id2}` })).json, { ok: true, available: false })
})

test('contacts write nothing personal to the logs', async () => {
  const lines: string[] = []
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info }
  for (const k of ['log', 'warn', 'error', 'info'] as const) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(' '))
  try {
    const seller = await person('Logless', '0722888999', true)
    const buyer = await person('Quiet', '0733888999', true)
    const item = await listed(seller.key)
    await contact(buyer.token, item)
    const o = await ord('create', { token: buyer.token, body: { item: item.toBase58(), dropoff: { address: 'Lavington, Nairobi' } } })
    await ord('contact', { token: buyer.token, query: `&id=${(o.json.order as { id: string }).id}` })
    await ord('contact', { token: seller.token, query: `&id=${(o.json.order as { id: string }).id}` })
  } finally {
    Object.assign(console, orig)
  }
  assert.ok(!lines.some((l) => /722888999|733888999|Logless|Quiet|wa\.me/.test(l)), lines.join('\n'))
})
