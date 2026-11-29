// Accounts: Privy access-token verification (ES256 with a locally generated key and an injected JWKS), the profile
// ops and their auth failures, wallet proofs, admin proofs and the devnet SOL sponsor (stubbed RPC).
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { generateKeyPairSync } from 'node:crypto'
import { callHandler, testPrivy, testWallet } from './_support.js'

process.env.HALISI_OFFLINE = '1'
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
const APP_ID = 'test-privy-app'
process.env.PRIVY_APP_ID = APP_ID
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'PRIVY_VERIFICATION_KEY', 'HALISI_SPONSOR_SECRET', 'VITE_PRIVY_APP_ID'])
  delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const auth = await import('../api/_lib/auth.js')
const accounts = await import('../api/_lib/account.js')
const { default: accountHandler } = await import('../api/account.js')
const client = await import('../src/lib/api.js')

const privy = testPrivy(APP_ID)
let jwksCalls = 0
auth.setJwksSource(async () => (jwksCalls++, privy.jwks()))

const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)
const bearer = (t: string) => ({ authorization: `Bearer ${t}` })
const acct = (op: string, o: { token?: string; body?: unknown; headers?: Record<string, string>; method?: string } = {}) =>
  callHandler(accountHandler, { url: `/api/account?op=${op}`, method: o.method, body: o.body, headers: { ...(o.token ? bearer(o.token) : {}), ...(o.headers ?? {}) } })

test('Privy JWT: ES256 from the JWKS, iss privy.io, aud = app id, not expired; anything else is BAD_TOKEN', async () => {
  const now = Math.floor(Date.now() / 1000)
  const ok = await auth.verifyPrivyJwt(privy.token('did:privy:alice'), APP_ID)
  assert.equal(ok.sub, 'did:privy:alice')
  assert.equal(ok.iss, 'privy.io')
  // the audience may be an array
  assert.equal((await auth.verifyPrivyJwt(privy.sign({ iss: 'privy.io', aud: ['x', APP_ID], sub: 'did:privy:a', exp: now + 60 }), APP_ID)).sub, 'did:privy:a')
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
  const bad: Array<[string, string]> = [
    ['wrong issuer', privy.sign({ iss: 'evil.io', aud: APP_ID, sub: 'did:privy:a', exp: now + 60 })],
    ['wrong audience', privy.sign({ iss: 'privy.io', aud: 'other-app', sub: 'did:privy:a', exp: now + 60 })],
    ['expired', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a', exp: now - 120 })],
    ['no exp', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a' })],
    ['issued in the future', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a', exp: now + 600, iat: now + 300 })],
    ['no sub', privy.sign({ iss: 'privy.io', aud: APP_ID, exp: now + 60 })],
    ['signed by another key', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a', exp: now + 60 }, { key: other })],
    ['alg none', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a', exp: now + 60 }, { header: { alg: 'none' } })],
    ['alg HS256', privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:a', exp: now + 60 }, { header: { alg: 'HS256' } })],
    ['malformed', 'abc.def'],
  ]
  for (const [what, t] of bad) await assert.rejects(auth.verifyPrivyJwt(t, APP_ID), code('BAD_TOKEN', 401), what)
  // a tampered payload fails the signature
  const [h, , s] = privy.token('did:privy:alice').split('.')
  const forged = `${h}.${Buffer.from(JSON.stringify({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:mallory', exp: now + 600 })).toString('base64url')}.${s}`
  await assert.rejects(auth.verifyPrivyJwt(forged, APP_ID), code('BAD_TOKEN'))
})

test('JWKS is cached; an unknown kid fails; PRIVY_VERIFICATION_KEY (PEM, \\n-escaped as in Vercel env) replaces the JWKS', async () => {
  auth.setJwksSource(async () => (jwksCalls++, privy.jwks()))
  jwksCalls = 0
  for (let i = 0; i < 5; i++) await auth.verifyPrivyJwt(privy.token('did:privy:c'), APP_ID)
  assert.equal(jwksCalls, 1, 'one JWKS fetch for many verifications')
  const foreign = privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:c', exp: Math.floor(Date.now() / 1000) + 60 }, { header: { kid: 'unknown' } })
  await assert.rejects(auth.verifyPrivyJwt(foreign, APP_ID), code('BAD_TOKEN'))

  const pem = privy.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/\n/g, '\\n')
  process.env.PRIVY_VERIFICATION_KEY = pem
  auth.setJwksSource(async () => {
    throw new Error('JWKS must not be fetched when PRIVY_VERIFICATION_KEY is set')
  })
  try {
    assert.equal((await auth.verifyPrivyJwt(privy.token('did:privy:pem'), APP_ID)).sub, 'did:privy:pem')
  } finally {
    delete process.env.PRIVY_VERIFICATION_KEY
    auth.setJwksSource(async () => (jwksCalls++, privy.jwks()))
  }
})

test('account endpoint auth failures: no token, a bad token, accounts off; unknown op and wrong method', async () => {
  assert.deepEqual([(await acct('me')).status, (await acct('me')).json.code], [401, 'AUTH_REQUIRED'])
  const r = await acct('me', { token: 'not.a.jwt' })
  assert.equal(r.status, 401)
  assert.equal(r.json.code, 'BAD_TOKEN')
  const basic = await acct('me', { headers: { authorization: 'Basic abc' } })
  assert.equal(basic.json.code, 'AUTH_REQUIRED')
  delete process.env.PRIVY_APP_ID
  try {
    const off = await acct('me', { token: privy.token('did:privy:a') })
    assert.equal(off.status, 503)
    assert.equal(off.json.code, 'AUTH_DISABLED')
  } finally {
    process.env.PRIVY_APP_ID = APP_ID
  }
  // the public VITE_ id also enables accounts
  delete process.env.PRIVY_APP_ID
  process.env.VITE_PRIVY_APP_ID = APP_ID
  try {
    assert.equal((await acct('me', { token: privy.token('did:privy:vite') })).status, 200)
  } finally {
    delete process.env.VITE_PRIVY_APP_ID
    process.env.PRIVY_APP_ID = APP_ID
  }
  assert.equal((await acct('nope')).json.code, 'UNKNOWN_OP')
  const wrong = await acct('me', { method: 'POST', body: {} })
  assert.equal(wrong.status, 405)
  assert.equal(wrong.json.code, 'METHOD')
})

test('register / update / delete: consent, Kenyan phone, roles, and a wallet the user proved (signature or identity token)', async () => {
  const user = 'did:privy:bob'
  const t = privy.token(user)
  const w = testWallet(base58Encode)
  const proof = (wallet = w, u = user, ts = Date.now()) => ({ ts, signature: wallet.signText(auth.walletProofMessage(u, wallet.address, ts)) })
  const base = { displayName: '  Bob   Otieno ', phone: '0712 345 678', roles: ['buyer', 'seller'], wallet: w.address, consent: true }

  assert.equal((await acct('me', { token: t })).json.account, null)
  assert.equal((await acct('register', { token: t, body: { ...base, consent: false, walletProof: proof() } })).json.code, 'CONSENT_REQUIRED')
  assert.equal((await acct('register', { token: t, body: { ...base, phone: '+1 555 0100', walletProof: proof() } })).json.code, 'BAD_PHONE')
  assert.equal((await acct('register', { token: t, body: { ...base, roles: ['admin'], walletProof: proof() } })).json.code, 'BAD_ROLES')
  assert.equal((await acct('register', { token: t, body: { ...base, displayName: '', walletProof: proof() } })).json.code, 'BAD_NAME')
  assert.equal((await acct('register', { token: t, body: base })).json.code, 'BAD_WALLET_PROOF')
  // a proof for another user, by another wallet, or too old is refused
  assert.equal((await acct('register', { token: t, body: { ...base, walletProof: proof(w, 'did:privy:mallory') } })).json.code, 'BAD_WALLET_PROOF')
  assert.equal((await acct('register', { token: t, body: { ...base, walletProof: proof(testWallet(base58Encode)) } })).json.code, 'BAD_WALLET_PROOF')
  assert.equal((await acct('register', { token: t, body: { ...base, walletProof: proof(w, user, Date.now() - 10 * 60_000) } })).json.code, 'BAD_WALLET_PROOF')

  const reg = await acct('register', { token: t, body: { ...base, walletProof: proof() } })
  assert.equal(reg.status, 200, JSON.stringify(reg.json))
  const a = reg.json.account as { displayName: string; phone: string; wallet: string; walletVerifiedBy: string; roles: string[]; userId: string }
  assert.equal(a.displayName, 'Bob Otieno')
  assert.equal(a.phone, '+254712345678')
  assert.equal(a.wallet, w.address)
  assert.equal(a.walletVerifiedBy, 'signature')
  assert.equal(a.userId, user)
  assert.deepEqual(a.roles, ['buyer', 'seller'])
  assert.equal(((await acct('me', { token: t })).json.account as { phone: string }).phone, '+254712345678')
  // the wallet belongs to Bob's account now: another account cannot take it over, even with a valid wallet signature
  const eve = 'did:privy:eve-takeover'
  const evil = await acct('register', { token: privy.token(eve), body: { ...base, walletProof: proof(w, eve) } })
  assert.deepEqual([evil.status, evil.json.code], [409, 'WALLET_TAKEN'])
  assert.equal((await accounts.accountByWallet(w.address))?.userId, user)

  // update: the phone alone; a new wallet needs a proof
  const up = await acct('update', { token: t, body: { phone: '+254 110 000 111' } })
  assert.equal((up.json.account as { phone: string }).phone, '+254110000111')
  const w2 = testWallet(base58Encode)
  assert.equal((await acct('update', { token: t, body: { wallet: w2.address } })).json.code, 'BAD_WALLET_PROOF')
  // the identity token's linked wallets prove it without a signature (and must be the same user)
  const idt = privy.sign({ iss: 'privy.io', aud: APP_ID, sub: user, exp: Math.floor(Date.now() / 1000) + 600, linked_accounts: JSON.stringify([{ type: 'wallet', chain_type: 'solana', address: w2.address }]) })
  const viaId = await acct('update', { token: t, body: { wallet: w2.address }, headers: { 'privy-id-token': idt } })
  assert.equal((viaId.json.account as { walletVerifiedBy: string }).walletVerifiedBy, 'privy')
  const otherId = privy.sign({ iss: 'privy.io', aud: APP_ID, sub: 'did:privy:eve', exp: Math.floor(Date.now() / 1000) + 600, linked_accounts: '[]' })
  assert.equal((await acct('me', { token: t, headers: { 'privy-id-token': otherId } })).json.code, 'BAD_TOKEN')
  // an identity token is not a session: refused as the Bearer token
  const asBearer = await acct('me', { token: idt })
  assert.deepEqual([asBearer.status, asBearer.json.code], [401, 'BAD_TOKEN'])

  // the update of someone without a profile
  assert.equal((await acct('update', { token: privy.token('did:privy:nobody'), body: { phone: '0712345678' } })).json.code, 'NO_ACCOUNT')
  // delete: gone
  assert.equal((await acct('delete', { token: t, body: {} })).json.account, null)
  assert.equal((await acct('me', { token: t })).json.account, null)
})

test('wallet and admin proof texts: the app signs exactly what the API checks', () => {
  assert.equal(client.walletProofMessage('did:privy:x', 'W', 5), auth.walletProofMessage('did:privy:x', 'W', 5))
  assert.equal(client.adminProofMessage('biz-review', 'W', 5, 'biz_1:approve'), auth.adminProofMessage('biz-review', 'W', 5, 'biz_1:approve'))
  assert.equal(client.adminProofMessage('outbox', 'W', 5), auth.adminProofMessage('outbox', 'W', 5))
})

test('admin proof: an admin wallet (HALISI_ADMIN_WALLETS) signing op, ts and target, each signature once', async () => {
  const admin = testWallet(base58Encode)
  const someone = testWallet(base58Encode)
  process.env.HALISI_ADMIN_WALLETS = `${testWallet(base58Encode).address}, ${admin.address}`
  try {
    const proof = (w = admin, op = 'biz-list', target?: string, ts = Date.now()) => ({ wallet: w.address, ts, signature: w.signText(auth.adminProofMessage(op, w.address, ts, target)) })
    const p = proof()
    assert.equal(await auth.requireAdmin('biz-list', p), admin.address)
    await assert.rejects(auth.requireAdmin('biz-list', p), code('BAD_ADMIN_PROOF'), 'replayed')
    // the same signed message in another spelling of the signature (no padding, URL-safe, a leading space) is a replay too
    const p2 = proof(admin, 'biz-list', undefined, p.ts + 1)
    assert.equal(await auth.requireAdmin('biz-list', p2), admin.address)
    for (const sig of [p2.signature.replace(/=+$/, ''), p2.signature.replace(/\+/g, '-').replace(/\//g, '_'), ` ${p2.signature}`])
      await assert.rejects(auth.requireAdmin('biz-list', { ...p2, signature: sig }), code('BAD_ADMIN_PROOF'), `replayed as ${JSON.stringify(sig)}`)
    await assert.rejects(auth.requireAdmin('biz-review', proof(admin, 'biz-list')), code('BAD_ADMIN_PROOF'), 'signed for another op')
    await assert.rejects(auth.requireAdmin('biz-review', proof(admin, 'biz-review', 'biz_1:approve'), 'biz_1:reject'), code('BAD_ADMIN_PROOF'), 'other target')
    await assert.rejects(auth.requireAdmin('biz-list', proof(admin, 'biz-list', undefined, Date.now() - 6 * 60_000)), code('BAD_ADMIN_PROOF'), 'stale')
    await assert.rejects(auth.requireAdmin('biz-list', proof(someone)), code('NOT_ADMIN', 403))
    await assert.rejects(auth.requireAdmin('biz-list', undefined), code('BAD_ADMIN_PROOF'))
  } finally {
    delete process.env.HALISI_ADMIN_WALLETS
  }
})

test('sponsor: off without HALISI_SPONSOR_SECRET; never on mainnet; once per wallet and user; only below 0.01 SOL', async () => {
  const user = 'did:privy:newbie'
  const t = privy.token(user)
  const w = testWallet(base58Encode)
  const ts = Date.now()
  await acct('register', {
    token: t,
    body: { displayName: 'New', phone: '0700000001', roles: ['buyer'], wallet: w.address, consent: true, walletProof: { ts, signature: w.signText(auth.walletProofMessage(user, w.address, ts)) } },
  })
  assert.equal((await acct('sponsor', { token: t, body: {} })).json.code, 'SPONSOR_DISABLED')

  process.env.HALISI_SPONSOR_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
  process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
  let genesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' // mainnet-beta
  let balance = 0
  const sent: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const r = JSON.parse(String(init.body)) as { method: string; params: unknown[] }
    const result =
      r.method === 'getGenesisHash'
        ? genesis
        : r.method === 'getBalance'
          ? { context: { slot: 1 }, value: balance }
          : r.method === 'getLatestBlockhash'
            ? { context: { slot: 1 }, value: { blockhash: base58Encode(nacl.randomBytes(32)), lastValidBlockHeight: 100 } }
            : r.method === 'sendTransaction'
              ? (sent.push(String(r.params[0])), 'sig' + sent.length)
              : null
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    const main = await acct('sponsor', { token: t, body: {} })
    assert.equal(main.status, 403)
    assert.equal(main.json.code, 'SPONSOR_MAINNET')
    // devnet from here (the genesis hash is cached per RPC URL)
    process.env.SOLANA_RPC_URL = 'http://rpc2.test.invalid'
    genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
    balance = 50_000_000
    assert.equal((await acct('sponsor', { token: t, body: {} })).json.code, 'SPONSOR_NOT_NEEDED')
    balance = 0
    const ok = await acct('sponsor', { token: t, body: {} })
    assert.equal(ok.status, 200, JSON.stringify(ok.json))
    assert.equal(ok.json.wallet, w.address)
    assert.equal(ok.json.lamports, 20_000_000)
    assert.equal(sent.length, 1)
    assert.equal((await acct('sponsor', { token: t, body: {} })).json.code, 'SPONSOR_USED')
    // a profile is required
    assert.equal((await acct('sponsor', { token: privy.token('did:privy:noprofile'), body: {} })).json.code, 'NO_ACCOUNT')
  } finally {
    globalThis.fetch = realFetch
    delete process.env.HALISI_SPONSOR_SECRET
  }
})

test('sponsor: the per-network limit counts the top-ups sent, not refused asks (retries, several new users behind one address)', async () => {
  // a fresh RPC URL: its genesis hash (devnet) is read once and cached
  process.env.HALISI_SPONSOR_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
  process.env.SOLANA_RPC_URL = 'http://rpc-limit.test.invalid'
  const ip = '203.0.113.77' // one venue Wi-Fi / mobile CGNAT address for everyone below
  const sent: string[] = []
  let balance = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const r = JSON.parse(String(init.body)) as { method: string; params: unknown[] }
    const result =
      r.method === 'getGenesisHash'
        ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
        : r.method === 'getBalance'
          ? { context: { slot: 1 }, value: balance }
          : r.method === 'getLatestBlockhash'
            ? { context: { slot: 1 }, value: { blockhash: base58Encode(nacl.randomBytes(32)), lastValidBlockHeight: 100 } }
            : r.method === 'sendTransaction'
              ? (sent.push(String(r.params[0])), 'sig' + sent.length)
              : null
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const ask = (token: string) => callHandler(accountHandler, { url: '/api/account?op=sponsor', body: {}, headers: bearer(token), ip })
  const newUser = async (n: number) => {
    const user = `did:privy:venue-${n}-${Math.random().toString(36).slice(2, 8)}`
    const t = privy.token(user)
    const w = testWallet(base58Encode)
    const ts = Date.now()
    const reg = await acct('register', {
      token: t,
      body: { displayName: `Guest ${n}`, phone: `07000001${String(n).padStart(2, '0')}`, roles: ['buyer'], wallet: w.address, consent: true, walletProof: { ts, signature: w.signText(auth.walletProofMessage(user, w.address, ts)) } },
    })
    assert.equal(reg.status, 200, JSON.stringify(reg.json))
    return t
  }
  try {
    // user 1 gets the top-up, then retries many times (the old app asked again before every short transaction)
    const first = await newUser(1)
    assert.equal((await ask(first)).status, 200)
    for (let i = 0; i < 5; i++) assert.equal((await ask(first)).json.code, 'SPONSOR_USED', `retry ${i + 1}`)
    // refused asks of others do not count either: no profile, not needed
    for (let i = 0; i < 3; i++) assert.equal((await ask(privy.token(`did:privy:noprofile-${i}`))).json.code, 'NO_ACCOUNT')
    const rich = await newUser(2)
    balance = 50_000_000
    assert.equal((await ask(rich)).json.code, 'SPONSOR_NOT_NEEDED')
    balance = 0
    // so the address still has its top-ups for two more new users ...
    assert.equal((await ask(await newUser(3))).status, 200)
    assert.equal((await ask(await newUser(4))).status, 200)
    assert.equal(sent.length, 3)
    // ... and the next one is refused (the limit guards real spend) without using up that user's own once
    const late = await newUser(5)
    const limited = await ask(late)
    assert.equal(limited.status, 429)
    assert.equal(limited.json.code, 'RATE_LIMITED')
    assert.equal(sent.length, 3)
    const elsewhere = await callHandler(accountHandler, { url: '/api/account?op=sponsor', body: {}, headers: bearer(late), ip: '198.51.100.9' })
    assert.equal(elsewhere.status, 200, 'the refused user can still get theirs from another network')
    assert.equal(sent.length, 4)
  } finally {
    globalThis.fetch = realFetch
    delete process.env.HALISI_SPONSOR_SECRET
  }
})

test('business applications: a recent verified registry result is reused; at most KYB_PER_USER_DAY billed lookups per user and day', async () => {
  const biz = await import('../api/_lib/biz.js')
  const userId = `did:privy:shop-${Math.random().toString(36).slice(2, 8)}`
  const w = testWallet(base58Encode)
  const user = { userId, linkedWallets: [w.address] }
  await accounts.registerAccount(user, { displayName: 'Shop', phone: '0712000999', roles: ['business'], wallet: w.address, consent: true })
  const apply = (registrationNumber: string, companyName = 'Duka Ltd') =>
    biz.applyBusiness(user, { consent: true, companyName, registrationNumber, contact: { name: 'Amina' }, issuerWallet: w.address })
  const first = await apply('CPR/2012/123456')
  assert.equal(first.kyb.status, 'verified')
  // the same company again: the same result, no new lookup (not counted)
  for (let i = 0; i < 5; i++) assert.equal((await apply('CPR/2012/123456')).kyb.jobRef, first.kyb.jobRef)
  // other numbers are new lookups: KYB_PER_USER_DAY in all (the first one counted), then 429
  for (let i = 1; i < biz.KYB_PER_USER_DAY; i++) assert.equal((await apply(`CPR/2012/12345${i}`)).kyb.status, 'verified')
  await assert.rejects(apply('CPR/2012/999999'), code('RATE_LIMITED', 429))
})
