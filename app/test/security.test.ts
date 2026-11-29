// Regression tests for the security review fixes. Each test names the finding it covers and fails on the code
// before its fix.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { Readable } from 'node:stream'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

// This file talks to a stubbed Solana RPC (below) instead of using HALISI_OFFLINE, so the real chain lookup of
// POST /api/photo runs, decoding accounts made with the real IDL. The store is the in-memory one.
const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM']) delete process.env[k]

const { base58Encode } = await import('../api/_lib/util.js')
const { photoMessage, savePhoto, setItemLookup, photoRole } = await import('../api/_lib/photo.js')
const { decodeIssuer, issuerPda } = await import('../api/_lib/chain.js')
const { default: photoHandler } = await import('../api/photo.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { PublicKey } = await import('@solana/web3.js')
const { verdictOf } = await import('../src/lib/verdict')
const { fmtUsdc } = await import('../src/lib/format')
const { priceLabels } = await import('../src/lib/listing')
// Client modules that touch DOM globals (localStorage, window) at call time are imported untyped (the API tsconfig has node types only).
const handoffModule: string = '../src/lib/handoff.ts'
const handoff = (await import(handoffModule)) as {
  handoffNeedsConfirm(dialog: { item?: string }): boolean
  parseHandoff(raw: string | null, nowMs?: number): { q: string; chipHash?: string; counter?: number } | null
}
const chipModule: string = '../src/lib/chip.ts'
const chip = (await import(chipModule)) as {
  scrubChipParams(href: string, extra?: Record<string, string>): string
  chipLink(origin: string, query: string): string
  chipQuery(input: string): string | null
}
const photoClientModule: string = '../src/lib/photo.ts'
const photoClient = (await import(photoClientModule)) as {
  issuerMaySetPhoto(item: { transferCount: number }, issuer: { approved: boolean } | null | undefined): boolean
}

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const code = (c: string) => (e: { code?: string }) => e.code === c

// ---------------------------------------------------------------------------------------------------------------
// Stubbed RPC: getAccountInfo answers from `accounts`, encoded with the program's real IDL.

const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
const coder = new BorshAccountsCoder(idl as never)
const accounts = new Map<string, Buffer>()
let rpcCalls = 0
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  rpcCalls++
  const req = JSON.parse(String(init.body)) as { method: string; params: [string] }
  assert.equal(req.method, 'getAccountInfo')
  const data = accounts.get(req.params[0])
  const value = data ? { data: [data.toString('base64'), 'base64'], owner: PROGRAM_ID, lamports: 1, executable: false } : null
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}) as typeof fetch

type Kp = nacl.SignKeyPair
const newKp = (): Kp => nacl.sign.keyPair()
const addr = (k: Kp): string => base58Encode(k.publicKey)

/** An item on the stubbed chain: owner, issuer authority, transfer_count, and the issuer's Issuer account. */
class ChainItem {
  readonly item = addr(newKp())
  owner: Kp
  readonly issuer: Kp
  constructor(o: { ownerIsIssuer?: boolean } = {}) {
    this.issuer = newKp()
    this.owner = o.ownerIsIssuer ? this.issuer : newKp()
  }
  async write(o: { transferCount?: number; approved?: boolean | null; owner?: Kp } = {}) {
    if (o.owner) this.owner = o.owner
    const issuer = new PublicKey(this.issuer.publicKey)
    accounts.set(
      this.item,
      await coder.encode('Item', {
        chip_hash: Array(32).fill(7), issuer, owner: new PublicKey(this.owner.publicKey), status: { Active: {} }, name: 'Phone',
        category: 'phone', serial_hash: Array(32).fill(0), last_counter: 5, transfer_count: o.transferCount ?? 1,
        registered_ts: new BN(1), stolen_ts: new BN(0), stolen_report_hash: Array(32).fill(0), bump: 255,
      }),
    )
    const pda = issuerPda(issuer).toBase58()
    if (o.approved === null) accounts.delete(pda)
    else accounts.set(pda, await coder.encode('Issuer', { authority: issuer, name: 'Duka Electronics', approved: o.approved ?? true, items: 1, bump: 254 }))
    return this
  }
}

const jpeg = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(1996)])
const hex = (b: Buffer) => createHash('sha256').update(b).digest('hex')
function body(item: string, signer: Kp, ts: number, img = jpeg()) {
  const sig = nacl.sign.detached(Buffer.from(photoMessage(item, hex(img), ts), 'utf8'), signer.secretKey)
  return { item, image: `data:image/jpeg;base64,${img.toString('base64')}`, ts, signer: addr(signer), signature: Buffer.from(sig).toString('base64') }
}
/** savePhoto with the server clock at `now`; resolves to the HTTP-ish outcome. */
const upload = async (it: ChainItem, signer: Kp, ts: number, now = ts): Promise<string> => {
  try {
    await savePhoto(body(it.item, signer, ts), now)
    return 'OK'
  } catch (e) {
    return (e as { code?: string }).code ?? String(e)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Finding: photo-upload authorization ignored issuer revocation (a revoked issuer kept write access forever).

test('photo: a revoked issuer can no longer set the photo; the owner still can (Issuer.approved is read from chain)', async () => {
  setItemLookup(null) // the real chain lookup, against the stubbed RPC
  const it = await new ChainItem().write({ approved: true })
  const t = Date.now()
  assert.equal(await upload(it, it.issuer, t), 'OK') // approved issuer, item not yet resold: allowed (unchanged)

  await it.write({ approved: false }) // admin: approve_issuer(false)
  assert.equal(await upload(it, it.issuer, t + 1), 'NOT_ALLOWED')
  assert.equal(await upload(it, it.owner, t + 2), 'OK')

  await it.write({ approved: null }) // no Issuer account at all: not approved either
  assert.equal(await upload(it, it.issuer, t + 3), 'NOT_ALLOWED')

  await it.write({ approved: true }) // re-approved
  assert.equal(await upload(it, it.issuer, t + 4), 'OK')

  // the error message names the rule (the client shows it as is)
  await it.write({ approved: false })
  await assert.rejects(savePhoto(body(it.item, it.issuer, t + 5), t + 5), (e: Error & { code?: string; status?: number }) =>
    e.code === 'NOT_ALLOWED' && e.status === 403 && /approved issuer/.test(e.message))
})

test('photo: decodeIssuer agrees with the real IDL and refuses other accounts', async () => {
  const a = new PublicKey(newKp().publicKey)
  for (const approved of [true, false]) {
    const d = await coder.encode('Issuer', { authority: a, name: 'x'.repeat(32), approved, items: 7, bump: 1 })
    assert.deepEqual(decodeIssuer(d), { authority: a.toBase58(), approved })
  }
  const item = await coder.encode('Sale', { item: a, seller: a, price_usdc: new BN(1), price_kes: new BN(1), created_ts: new BN(1), bump: 1 })
  assert.throws(() => decodeIssuer(item), /not an Issuer/)
})

test('photo: an RPC failure while reading the issuer is a 503, not a silent "not approved"', async () => {
  setItemLookup(null)
  const it = await new ChainItem().write()
  const real = globalThis.fetch
  let n = 0
  globalThis.fetch = (async (u: string, i: RequestInit) => (++n === 1 ? real(u, i) : new Response('{}', { status: 502 }))) as typeof fetch
  try {
    await assert.rejects(savePhoto(body(it.item, it.issuer, Date.now())), (e: { code?: string; status?: number }) => e.code === 'RPC_ERROR' && e.status === 503)
  } finally {
    globalThis.fetch = real
  }
})

// ---------------------------------------------------------------------------------------------------------------
// Finding (unverified low, applied): the issuer kept lifetime photo-overwrite power after the item changed hands.

test('photo: the issuer loses its say once the item changes hands; the owner always has it', async () => {
  setItemLookup(null)
  const t = Date.now()
  // registered straight to a customer and never moved: the issuer may still set the catalog photo (A1, unchanged)
  const it = await new ChainItem().write({ transferCount: 1 })
  assert.equal(await upload(it, it.issuer, t), 'OK')
  // the customer sells or gives it away: the new owner decides, the issuer no longer can
  const buyer = newKp()
  await it.write({ transferCount: 2, owner: buyer })
  assert.equal(await upload(it, it.issuer, t + 1), 'NOT_ALLOWED')
  assert.equal(await upload(it, buyer, t + 2), 'OK')

  // an issuer that registered the item to itself and sold it: owner while it held it, then nothing
  const own = await new ChainItem({ ownerIsIssuer: true }).write({ transferCount: 1 })
  assert.equal(await upload(own, own.issuer, t), 'OK')
  await own.write({ transferCount: 2, owner: newKp() })
  assert.equal(await upload(own, own.issuer, t + 1), 'NOT_ALLOWED')

  // the rule itself, and the client's copy of it (which decides whether the item page offers the photo button)
  const info = { owner: 'O', issuer: 'I', issuerApproved: true, transferCount: 1 }
  assert.equal(photoRole(info, 'O'), 'owner')
  assert.equal(photoRole(info, 'I'), 'issuer')
  assert.equal(photoRole(info, 'X'), null)
  assert.equal(photoRole({ ...info, issuerApproved: false }, 'I'), null)
  assert.equal(photoRole({ ...info, transferCount: 2 }, 'I'), null)
  assert.equal(photoRole({ ...info, transferCount: 2, issuerApproved: false }, 'O'), 'owner')
  for (const [tc, approved] of [[1, true], [1, false], [2, true], [3, false]] as const)
    assert.equal(photoClient.issuerMaySetPhoto({ transferCount: tc }, { approved }), photoRole({ ...info, transferCount: tc, issuerApproved: approved }, 'I') === 'issuer')
  assert.equal(photoClient.issuerMaySetPhoto({ transferCount: 1 }, undefined), false)
  assert.match(src('pages/ItemPage.tsx'), /issuerMaySetPhoto\(item, issuer\)/)
})

// ---------------------------------------------------------------------------------------------------------------
// Finding (unverified low, applied): a future-dated photo (60 s skew) + PHOTO_NEWER let a departing owner, or the
// issuer, block the next owner's upload.

test('photo: a newer photo left by someone who lost their say does not block the current owner', async () => {
  setItemLookup(null)
  const now = Date.now()
  const seller = newKp()
  const it = await new ChainItem().write({ owner: seller })
  // the seller signs a minute ahead (the allowed skew) right before the sale ...
  assert.equal(await upload(it, seller, now + 60_000, now), 'OK')
  const buyer = newKp()
  await it.write({ transferCount: 2, owner: buyer }) // ... the sale lands
  assert.equal(await upload(it, buyer, now, now), 'OK') // the buyer is not blocked (was 409 PHOTO_NEWER)

  // the same for a revoked issuer's future-dated photo
  const it2 = await new ChainItem().write()
  assert.equal(await upload(it2, it2.issuer, now + 60_000, now), 'OK')
  await it2.write({ approved: false })
  assert.equal(await upload(it2, it2.owner, now, now), 'OK')

  // and the owner outranks the issuer: an approved issuer's future-dated photo does not block the owner either
  const it3 = await new ChainItem().write()
  assert.equal(await upload(it3, it3.issuer, now + 60_000, now), 'OK')
  assert.equal(await upload(it3, it3.owner, now, now), 'OK')
  // ... but the issuer cannot put an older upload back over the owner's newer photo
  assert.equal(await upload(it3, it3.issuer, now - 1_000, now), 'PHOTO_NEWER')
})

test('photo: rollback protection still holds while the newer photo\'s signer keeps its say', async () => {
  setItemLookup(null)
  const now = Date.now()
  const it = await new ChainItem().write()
  const old = body(it.item, it.owner, now - 30_000) // a captured request, replayed later
  assert.equal(await upload(it, it.owner, now, now), 'OK')
  await assert.rejects(savePhoto(old, now), code('PHOTO_NEWER'))
  // the issuer replaying its own older upload over its newer one
  const it2 = await new ChainItem().write()
  const oldIssuer = body(it2.item, it2.issuer, now - 30_000)
  assert.equal(await upload(it2, it2.issuer, now, now), 'OK')
  await assert.rejects(savePhoto(oldIssuer, now), code('PHOTO_NEWER'))
})

// ---------------------------------------------------------------------------------------------------------------
// Finding (unverified low, applied): GET /api/photo 404s were uncacheable (every shop view hit the function + store).

test('photo: "no photo" is briefly CDN-cacheable; a stored photo keeps its 60 s cache', async () => {
  const item = addr(newKp())
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 0,
    writableEnded: false,
    body: '',
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v)
    },
    end(b?: string) {
      this.body = String(b ?? '')
      this.writableEnded = true
    },
  }
  const req = Object.assign(Readable.from([]), { method: 'GET', url: `/api/photo?item=${item}`, headers: { host: 'halisi.example' }, socket: { remoteAddress: '10.9.9.9' } })
  await photoHandler(req as never, res as never)
  assert.equal(res.statusCode, 404)
  assert.equal(JSON.parse(res.body).code, 'NO_PHOTO')
  assert.equal(headers['cache-control'], 'public, max-age=30')
  assert.equal(headers['vercel-cdn-cache-control'], 'max-age=30')
  assert.equal(headers['content-type'], 'application/json; charset=utf-8')
})

// ---------------------------------------------------------------------------------------------------------------
// Finding: the tap result page (#/t) showed the green GENUINE banner for an unapproved or revoked issuer.

test('verdict: GENUINE only for an approved issuer; the tap page, item page and shop badge all use it', () => {
  assert.equal(verdictOf(null, { approved: true }), 'unknown')
  assert.equal(verdictOf(undefined, undefined), 'unknown')
  assert.equal(verdictOf({ stolen: true }, { approved: true }), 'stolen')
  assert.equal(verdictOf({ stolen: true }, { approved: false }), 'stolen')
  assert.equal(verdictOf({ stolen: false }, { approved: true }), 'genuine')
  assert.equal(verdictOf({ stolen: false }, { approved: false }), 'unapproved') // revoked or never approved
  assert.equal(verdictOf({ stolen: false }, null), 'unapproved') // Issuer account missing or not fetched
  assert.equal(verdictOf({ stolen: false }, undefined), 'unapproved')

  const check = src('pages/CheckPage.tsx')
  assert.match(check, /verdictOf\(item, issuer\)/)
  assert.match(check, /verdict === 'genuine' \?/)
  assert.match(check, /title="ISSUER NOT APPROVED"/)
  // the old headline decided GENUINE from item.stolen alone
  assert.doesNotMatch(check, /item\.stolen \? \(\s*<Banner kind="stolen"[^]*?\) : \(\s*<Banner kind="genuine"/)
  // the tap page refetches when the admin approves or revokes the issuer
  assert.match(check, /knownIssuer\?\.approved/)
  assert.match(src('pages/ItemPage.tsx'), /verdictOf\(item, issuer\)/)
  assert.match(src('components/ItemCard.tsx'), /verdictOf\(item, issuer\)/)
})

// ---------------------------------------------------------------------------------------------------------------
// Finding: Register / Buy / Transfer tap dialogs auto-accepted any chip tap handed over from another tab, so a chip
// link opened in the browser while "Tap the new chip" was open registered that stranger's chip under the issuer.

test('tap hand-off: a dialog that accepts any chip (Register) asks first; item-bound dialogs (Buy, Transfer) need not', () => {
  assert.equal(handoff.handoffNeedsConfirm({}), true) // Register: no item binding
  assert.equal(handoff.handoffNeedsConfirm({ item: undefined }), true)
  assert.equal(handoff.handoffNeedsConfirm({ item: '' }), true)
  assert.equal(handoff.handoffNeedsConfirm({ item: addr(newKp()) }), false) // the API refuses another item's chip (ITEM_MISMATCH)

  // the hand-off carries the verified tap's chip and counter, so the confirmation can show which chip it is
  const now = 1_700_000_000_000
  const chipHash = 'ab'.repeat(32)
  assert.deepEqual(handoff.parseHandoff(JSON.stringify({ q: 'picc=A&cmac=B', at: now - 1000, chipHash, counter: 7 }), now), { q: 'picc=A&cmac=B', chipHash, counter: 7 })
  assert.deepEqual(handoff.parseHandoff(JSON.stringify({ q: 'picc=A&cmac=B', at: now, chipHash: '<b>x</b>', counter: 'x' }), now), { q: 'picc=A&cmac=B', chipHash: undefined, counter: undefined })
  assert.equal(handoff.parseHandoff(JSON.stringify({ q: 'picc=A&cmac=B', at: now - 120_000 }), now), null) // 2 minutes old
  assert.equal(handoff.parseHandoff(JSON.stringify({ q: 1, at: now }), now), null)
  assert.equal(handoff.parseHandoff('not json', now), null)
  assert.equal(handoff.parseHandoff(null, now), null)

  const dialog = src('components/TapDialog.tsx')
  assert.match(dialog, /handoffNeedsConfirm\(\{ item \}\)/)
  assert.match(dialog, /needsConfirm \? setHeld\(t\) : void verifyRef\.current\(t\.q\)/)
  assert.doesNotMatch(dialog, /onTapHandoff\(\(q\) => void verifyRef\.current\(q\)\)/) // the old unconditional auto-accept
})

// ---------------------------------------------------------------------------------------------------------------
// Finding (unverified low, applied): the Pay button showed a price rounded to 2 decimals while the transaction sent
// the full 6-decimal amount.

test('fmtUsdc: the shown price is exactly the amount the transaction moves', () => {
  assert.equal(fmtUsdc(249_994_999n, 'en-US'), '249.994999') // was "249.99"
  assert.equal(fmtUsdc(199_999_999n, 'en-US'), '199.999999') // was "200"
  assert.equal(fmtUsdc(1n, 'en-US'), '0.000001') // was "0"
  assert.equal(fmtUsdc(200_000_000n, 'en-US'), '200')
  assert.equal(fmtUsdc(120_500_000n, 'en-US'), '120.5')
  assert.equal(fmtUsdc(1_234_567_890_123n, 'en-US'), '1,234,567.890123')
  assert.equal(fmtUsdc(18_446_744_073_709_551_615n, 'en-US'), '18,446,744,073,709.551615') // u64::MAX, no float rounding
  assert.equal(fmtUsdc(5_000_000, 'en-US'), '5')
  assert.equal(fmtUsdc(0n, 'en-US'), '0')
  assert.equal(fmtUsdc(1_500_000n, 'de-DE'), '1,5')
  // the shop card / item page price labels and the Pay button (BuyFlow's USDC panel) all go through fmtUsdc
  assert.match(priceLabels({ priceUsdc: 249_994_999n, priceKes: 0n })[0], /^249[.,]994999 USDC$/)
  assert.match(src('components/buy/UsdcPanel.tsx'), /Pay \{fmtUsdc\(sale\.priceUsdc\)\} USDC/)
  assert.match(src('components/BuyFlow.tsx'), /<UsdcPanel sale=\{sale\}/)
})

// ---------------------------------------------------------------------------------------------------------------
// Finding (unverified low, applied): on the tap page the chip URL (picc/cmac) stayed in the address bar, and Privy's
// Google login sends window.location.href to auth.privy.io as its OAuth return address.

test('tap page: the spent chip parameters leave the address bar; Copy link keeps the chip URL', () => {
  const s = chip.scrubChipParams
  assert.equal(s('http://localhost:5199/#/t?picc=00AA&cmac=11BB', { used: 'Item111' }), 'http://localhost:5199/#/t?used=Item111')
  assert.equal(s('https://halisi.example/#/t?uid=04a1&sig=xyz'), 'https://halisi.example/#/t')
  assert.equal(s('https://halisi.example/t?picc=00AA&cmac=11BB'), 'https://halisi.example/t') // before main.tsx folds it
  assert.equal(s('https://halisi.example/?x=1#/t?cmac=1&keep=2&picc=2'), 'https://halisi.example/?x=1#/t?keep=2')
  assert.equal(s('https://halisi.example/#/shop'), 'https://halisi.example/#/shop')
  for (const u of [s('http://localhost:5199/#/t?picc=00AA&cmac=11BB', { used: 'X' }), s('https://h.example/t?uid=1&sig=2')])
    assert.equal(chip.chipQuery(u), null, u) // nothing left that verifies as a tap

  const q = 'picc=00AA&cmac=11BB'
  assert.equal(chip.chipLink('https://halisi.example', q), 'https://halisi.example/#/t?picc=00AA&cmac=11BB')
  assert.equal(chip.chipQuery(chip.chipLink('https://halisi.example', q)), q)

  const check = src('pages/CheckPage.tsx')
  assert.match(check, /scrubChipParams\(window\.location\.href, \{ used: tap\.item \}\)/)
  assert.match(check, /window\.history\.replaceState\(/)
  assert.match(check, /useState\(\(\) => chipQuery\(params\.toString\(\)\)\)/) // the query survives the scrub
  assert.doesNotMatch(check, /writeText\(window\.location\.href\)/)
})

test('CSP: scripts only from this origin (and Privy\'s captcha hosts), no plugins, no <base>, forms to this origin, no framing', () => {
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> }
  const all = vercel.headers.find((h) => h.source === '/(.*)')?.headers ?? []
  const csp = all.find((h) => h.key === 'Content-Security-Policy')?.value ?? ''
  const dir = new Map(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v]))
  assert.deepEqual(dir.get('script-src')?.slice(0, 1), ["'self'"])
  for (const v of dir.get('script-src') ?? []) assert.ok(v === "'self'" || /^https:\/\/(challenges\.cloudflare\.com|(\*\.)?hcaptcha\.com)$/.test(v), `script-src ${v}`)
  assert.ok(!/unsafe-inline|unsafe-eval|data:|blob:/.test((dir.get('script-src') ?? []).join(' ')), 'no inline or eval scripts')
  assert.deepEqual(dir.get('object-src'), ["'none'"])
  assert.deepEqual(dir.get('base-uri'), ["'none'"])
  assert.deepEqual(dir.get('form-action'), ["'self'"])
  assert.deepEqual(dir.get('frame-ancestors'), ["'none'"])
  assert.ok(dir.has('worker-src'), 'workers do not fall back to script-src')
  // connect-src / default-src stay open: wallets (Mobile Wallet Adapter's local socket, WalletConnect), Privy and the RPC
  // Worker need hosts this file cannot list without breaking the in-person sale on some phone
  assert.ok(!dir.has('default-src') && !dir.has('connect-src'))
  // the built page has no inline script that script-src 'self' would block
  assert.doesNotMatch(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /<script(?![^>]*\bsrc=)[^>]*>/)
  for (const k of ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy']) assert.ok(all.some((h) => h.key === k), k)
})

test('rpc stub was used (the chain lookup really ran)', () => {
  assert.ok(rpcCalls > 0)
})
