import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { Readable } from 'node:stream'
import { createHash, randomBytes } from 'node:crypto'

process.env.HALISI_OFFLINE = '1'
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'

const { base58Encode } = await import('../api/_lib/util.js')
const { setItemLookup, photoMessage, PHOTO_MAX_BYTES, savePhoto } = await import('../api/_lib/photo.js')
const { readJson, MAX_BODY_BYTES } = await import('../api/_lib/http.js')
const { default: photoHandler } = await import('../api/photo.js')
// The client module uses DOM types, which the API tsconfig (node types only) does not load, so it is imported untyped.
const clientModule: string = '../src/lib/photo.ts'
const lib = (await import(clientModule)) as {
  PHOTO_MAX_BYTES: number
  photoMessage(item: string, sha256Hex: string, ts: number): string
  photoUrl(item: string, version?: string): string
  uploadPhoto(
    item: string,
    p: { dataUrl: string; bytes: number; sha256Hex: string; mime: 'image/jpeg' | 'image/webp' },
    signer: { publicKey: { toBase58(): string }; signMessage: (m: Uint8Array) => Promise<Uint8Array> },
  ): Promise<{ sha256: string }>
}

type Kp = nacl.SignKeyPair
const newKp = (): Kp => nacl.sign.keyPair()
const addr = (k: Kp): string => base58Encode(k.publicKey)

/** Items "on chain" for this test file: HALISI_OFFLINE has no RPC, so the lookup is injected. */
const items = new Map<string, { owner: string; issuer: string; issuerApproved: boolean; transferCount: number }>()
setItemLookup(async (item) => items.get(item) ?? null)

function newItem() {
  const owner = newKp()
  const issuer = newKp()
  const item = addr(newKp())
  items.set(item, { owner: addr(owner), issuer: addr(issuer), issuerApproved: true, transferCount: 1 })
  return { item, owner, issuer }
}

const jpeg = (n = 2000): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n - 4)])
const webp = (n = 2000): Buffer => {
  const b = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), randomBytes(n - 16)])
  b.writeUInt32LE(n - 8, 4)
  return b
}
const dataUrl = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString('base64')}`
const hex = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** A signed upload body; `over` replaces fields after signing. */
function body(item: string, signer: Kp, img: Buffer, o: { mime?: string; ts?: number; signedHash?: string; over?: Record<string, unknown> } = {}) {
  const ts = o.ts ?? Date.now()
  const msg = Buffer.from(photoMessage(item, o.signedHash ?? hex(img), ts), 'utf8')
  const signature = Buffer.from(nacl.sign.detached(msg, signer.secretKey)).toString('base64')
  return { item, image: dataUrl(o.mime ?? 'image/jpeg', img), ts, signer: addr(signer), signature, ...(o.over ?? {}) }
}

let ipN = 0
const freshIp = () => `10.42.${Math.floor(++ipN / 250)}.${ipN % 250}`

/** Call the real handler with a fake Node request / response. */
async function call(o: { method?: string; path?: string; headers?: Record<string, string>; json?: unknown; raw?: string; ip?: string }) {
  const raw = o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json))
  const req = Object.assign(Readable.from(raw === undefined ? [] : [Buffer.from(raw)]), {
    method: o.method ?? 'POST',
    url: o.path ?? '/api/photo',
    headers: { host: 'halisi.example', ...(raw !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) },
    socket: { remoteAddress: o.ip ?? freshIp() },
  })
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 0,
    writableEnded: false,
    body: Buffer.alloc(0) as Buffer,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v)
    },
    end(b?: string | Buffer) {
      this.body = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(b)
      this.writableEnded = true
    },
  }
  await photoHandler(req as never, res as never)
  const isJson = (headers['content-type'] ?? '').startsWith('application/json')
  return { status: res.statusCode, headers, bytes: res.body, json: (isJson ? JSON.parse(res.body.toString('utf8')) : {}) as { ok?: boolean; code?: string; sha256?: string } }
}
const get = (item: string, headers: Record<string, string> = {}) => call({ method: 'GET', path: `/api/photo?item=${encodeURIComponent(item)}`, headers })

test('owner uploads a photo; GET returns the identical bytes with cache headers', async () => {
  const { item, owner } = newItem()
  const img = jpeg(5000)
  const r = await call({ json: body(item, owner, img) })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.equal(r.json.sha256, hex(img))

  const g = await get(item)
  assert.equal(g.status, 200)
  assert.deepEqual(g.bytes, img)
  assert.equal(g.headers['content-type'], 'image/jpeg')
  assert.equal(g.headers['cache-control'], 'public, max-age=60')
  assert.equal(g.headers['etag'], `"${hex(img)}"`)
  assert.equal(g.headers['x-content-type-options'], 'nosniff')
  assert.equal(g.headers['content-length'], String(img.length))

  // conditional GET, and a cache-busting ?v= is ignored by the server
  const c = await get(item, { 'if-none-match': `"${hex(img)}"` })
  assert.equal(c.status, 304)
  assert.equal(c.bytes.length, 0)
  const v = await call({ method: 'GET', path: `/api/photo?item=${item}&v=${hex(img)}` })
  assert.deepEqual(v.bytes, img)

  // the owner replaces it with a WebP
  const w = webp(3000)
  assert.equal((await call({ json: body(item, owner, w, { mime: 'image/webp' }) })).status, 200)
  const g2 = await get(item)
  assert.equal(g2.headers['content-type'], 'image/webp')
  assert.deepEqual(g2.bytes, w)
})

test('the issuer may set the photo; any other wallet may not', async () => {
  const { item, issuer } = newItem()
  const img = jpeg()
  assert.equal((await call({ json: body(item, issuer, img) })).status, 200)
  assert.deepEqual((await get(item)).bytes, img)

  const stranger = newKp()
  const r = await call({ json: body(item, stranger, jpeg()) }) // validly signed, but not the owner or issuer
  assert.equal(r.status, 403)
  assert.equal(r.json.code, 'NOT_ALLOWED')
  assert.deepEqual((await get(item)).bytes, img) // unchanged

  // a signer that names the owner but signed with another key
  const { item: item2, owner } = newItem()
  const forged = body(item2, stranger, jpeg(), { over: { signer: addr(owner) } })
  assert.equal((await call({ json: forged })).json.code, 'BAD_SIGNATURE')
})

test('stale or future timestamps are refused', async () => {
  const { item, owner } = newItem()
  const old = await call({ json: body(item, owner, jpeg(), { ts: Date.now() - 6 * 60_000 }) })
  assert.equal(old.status, 400)
  assert.equal(old.json.code, 'STALE_TS')
  assert.equal((await call({ json: body(item, owner, jpeg(), { ts: Date.now() + 6 * 60_000 }) })).json.code, 'STALE_TS')
  // only a small future skew is allowed (a far-future ts would block the next owner's uploads, see PHOTO_NEWER)
  assert.equal((await call({ json: body(item, owner, jpeg(), { ts: Date.now() + 2 * 60_000 }) })).json.code, 'STALE_TS')
  assert.equal((await call({ json: body(item, owner, jpeg(), { ts: Date.now() - 4 * 60_000 }) })).status, 200) // inside 5 min
  assert.equal((await call({ json: body(item, owner, jpeg(), { ts: Date.now() + 30_000 }) })).status, 200) // small clock skew
  assert.equal((await call({ json: { ...body(item, owner, jpeg()), ts: String(Date.now()) } })).json.code, 'BAD_TS')
})

test('oversized, wrong-type and malformed images are refused', async () => {
  const { item, owner } = newItem()
  const big = await call({ json: body(item, owner, jpeg(PHOTO_MAX_BYTES + 1)) })
  assert.equal(big.status, 413)
  assert.equal(big.json.code, 'IMAGE_TOO_LARGE')
  assert.equal((await call({ json: body(item, owner, jpeg(PHOTO_MAX_BYTES)) })).status, 200) // exactly 150 KB fits

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(500)])
  const badType = await call({ json: body(item, owner, png, { mime: 'image/png' }) })
  assert.equal(badType.status, 400)
  assert.equal(badType.json.code, 'BAD_IMAGE')
  assert.equal((await call({ json: body(item, owner, png) })).json.code, 'BAD_IMAGE') // PNG bytes declared as JPEG
  assert.equal((await call({ json: body(item, owner, webp()) })).json.code, 'BAD_IMAGE') // WebP bytes declared as JPEG
  assert.equal((await call({ json: body(item, owner, jpeg(), { mime: 'image/webp' }) })).json.code, 'BAD_IMAGE')
  assert.equal((await call({ json: body(item, owner, jpeg(), { mime: 'image/svg+xml' }) })).json.code, 'BAD_IMAGE')
  const notB64 = body(item, owner, jpeg(), { over: { image: 'data:image/jpeg;base64,/9j/4AAQ*' } })
  assert.equal((await call({ json: notB64 })).json.code, 'BAD_IMAGE')
  assert.equal((await call({ json: body(item, owner, jpeg(), { over: { image: 42 } }) })).json.code, 'BAD_IMAGE')
  assert.equal((await get(item)).bytes.length, PHOTO_MAX_BYTES) // only the 150 KB upload was stored
})

test('a tampered signature, or a signature over other bytes, is refused', async () => {
  const { item, owner } = newItem()
  const b = body(item, owner, jpeg())
  const sig = Buffer.from(b.signature, 'base64')
  sig[10] ^= 1
  const r = await call({ json: { ...b, signature: sig.toString('base64') } })
  assert.equal(r.status, 401)
  assert.equal(r.json.code, 'BAD_SIGNATURE')
  // signed for one image, sent with another
  assert.equal((await call({ json: { ...b, image: dataUrl('image/jpeg', jpeg()) } })).json.code, 'BAD_SIGNATURE')
  // signed for another item
  const { item: other } = newItem()
  assert.equal((await call({ json: { ...b, item: other } })).json.code, 'BAD_SIGNATURE')
  // signed at another time
  assert.equal((await call({ json: { ...b, ts: b.ts + 1 } })).json.code, 'BAD_SIGNATURE')
  assert.equal((await call({ json: { ...b, signature: 'AAAA' } })).json.code, 'BAD_SIGNATURE')
  // the same signature re-encoded as (R, S + L) verifies in tweetnacl, but is not canonical
  const L = 2n ** 252n + 27742317777372353535851937790883648493n
  const good = Buffer.from(b.signature, 'base64')
  let s = 0n
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(good[i])
  s += L
  const mall = Buffer.from(good)
  for (let i = 32; i < 64; i++, s >>= 8n) mall[i] = Number(s & 0xffn)
  const msg = Buffer.from(photoMessage(item, hex(Buffer.from(b.image.split(',')[1], 'base64')), b.ts), 'utf8')
  assert.ok(nacl.sign.detached.verify(msg, mall, owner.publicKey))
  const m = await call({ json: { ...b, signature: mall.toString('base64') } })
  assert.equal(m.status, 400)
  assert.equal(m.json.code, 'BAD_SIGNATURE')
  assert.equal((await get(item)).status, 404)
})

test('missing photo is 404 NO_PHOTO; a bad or unknown item is refused', async () => {
  const { item, owner } = newItem()
  const g = await get(item)
  assert.equal(g.status, 404)
  assert.equal(g.json.code, 'NO_PHOTO')
  assert.equal(g.headers['cache-control'], 'public, max-age=30') // "no photo" is cacheable too, briefly
  for (const bad of ['', 'not-a-key', '2'.repeat(3000), '0OIl' + item.slice(4)]) {
    const r = await get(bad)
    assert.equal(r.status, 400, bad)
    assert.equal(r.json.code, 'BAD_ITEM')
  }
  assert.equal((await call({ method: 'GET', path: '/api/photo' })).json.code, 'BAD_ITEM')
  const unknown = addr(newKp())
  const r = await call({ json: body(unknown, owner, jpeg()) })
  assert.equal(r.status, 404)
  assert.equal(r.json.code, 'NO_ITEM')
  assert.equal((await call({ json: body('xyz', owner, jpeg()) })).json.code, 'BAD_ITEM')
})

test('an older signed upload cannot replace a newer photo (replay after a transfer)', async () => {
  const { item, owner } = newItem()
  const oldBody = body(item, owner, jpeg(), { ts: Date.now() - 60_000 })
  const newer = jpeg()
  assert.equal((await call({ json: body(item, owner, newer) })).status, 200)
  const r = await call({ json: oldBody })
  assert.equal(r.status, 409)
  assert.equal(r.json.code, 'PHOTO_NEWER')
  assert.deepEqual((await get(item)).bytes, newer)
})

test('HTTP: same-origin <img> loads pass, cross-site fetches and other methods do not, POST is rate-limited', async () => {
  const { item, owner } = newItem()
  const img = jpeg()
  assert.equal((await call({ json: body(item, owner, img), headers: { origin: 'https://halisi.example' } })).status, 200)
  assert.equal((await get(item)).status, 200) // <img>: no Origin header
  assert.equal((await get(item, { origin: 'https://halisi.example' })).status, 200)
  assert.equal((await get(item, { origin: 'https://evil.example' })).json.code, 'BAD_ORIGIN')
  assert.equal((await call({ json: body(item, owner, jpeg()), headers: { origin: 'https://evil.example' } })).json.code, 'BAD_ORIGIN')
  assert.equal((await call({ method: 'DELETE', path: `/api/photo?item=${item}` })).status, 405)
  assert.equal((await call({ raw: 'x', headers: { 'content-type': 'text/plain' } })).json.code, 'BAD_CONTENT_TYPE')

  const ip = freshIp()
  const codes: Array<string | undefined> = []
  for (let i = 0; i < 11; i++) codes.push((await call({ json: { item: 'x' }, ip })).json.code)
  assert.deepEqual(codes.slice(0, 10), Array(10).fill('BAD_ITEM'))
  assert.equal(codes[10], 'RATE_LIMITED')
  for (let i = 0; i < 20; i++) assert.equal((await get(item, {})).status, 200) // GET is not limited
})

test('body limit: 256 KB for photo uploads only, the default stays 64 KB', async () => {
  const { item, owner } = newItem()
  const near = body(item, owner, jpeg(PHOTO_MAX_BYTES)) // ~200 KB of JSON
  assert.ok(JSON.stringify(near).length > MAX_BODY_BYTES)
  assert.equal((await call({ json: near })).status, 200)
  const huge = await call({ json: { ...near, pad: 'a'.repeat(300 * 1024) } })
  assert.equal(huge.status, 413)
  assert.equal(huge.json.code, 'TOO_LARGE')
  assert.equal((await call({ json: near, headers: { 'content-length': String(300 * 1024) } })).json.code, 'TOO_LARGE')

  const mk = (s: string) =>
    Object.assign(Readable.from([Buffer.from(s)]), { headers: { 'content-type': 'application/json' }, socket: {} }) as never
  const payload = JSON.stringify({ pad: 'a'.repeat(70 * 1024) })
  await assert.rejects(readJson(mk(payload)), (e: { code?: string }) => e.code === 'TOO_LARGE')
  assert.equal(((await readJson(mk(payload), 256 * 1024)) as { pad: string }).pad.length, 70 * 1024)
})

test('client and server agree on the signed message and the photo URL', async () => {
  const { item, owner } = newItem()
  const img = jpeg()
  assert.equal(lib.photoMessage(item, hex(img), 1700000000000), photoMessage(item, hex(img), 1700000000000))
  assert.equal(lib.photoUrl(item), `/api/photo?item=${item}`)
  assert.equal(lib.photoUrl(item, 'abc'), `/api/photo?item=${item}&v=abc`)
  assert.equal(lib.PHOTO_MAX_BYTES, PHOTO_MAX_BYTES)

  // uploadPhoto signs with the wallet and posts the contract's body (fetch is stubbed onto the real handler)
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const r = await call({ raw: String(init.body) })
    return new Response(r.bytes.toString('utf8'), { status: r.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  try {
    const { PublicKey } = await import('@solana/web3.js')
    const prepared = { dataUrl: dataUrl('image/jpeg', img), bytes: img.length, sha256Hex: hex(img), mime: 'image/jpeg' as const }
    const signer = { publicKey: new PublicKey(owner.publicKey), signMessage: async (m: Uint8Array) => nacl.sign.detached(m, owner.secretKey) }
    assert.deepEqual(await lib.uploadPhoto(item, prepared, signer), { sha256: hex(img) })
    assert.deepEqual((await get(item)).bytes, img)
    const stranger = newKp()
    const bad = { publicKey: new PublicKey(stranger.publicKey), signMessage: async (m: Uint8Array) => nacl.sign.detached(m, stranger.secretKey) }
    await assert.rejects(lib.uploadPhoto(item, prepared, bad), (e: Error & { code?: string }) => e.code === 'NOT_ALLOWED' && /owner \(or its approved issuer/.test(e.message))
  } finally {
    globalThis.fetch = realFetch
  }
})

test('savePhoto can be called directly with an injected clock', async () => {
  const { item, owner } = newItem()
  const b = body(item, owner, jpeg(), { ts: 1_000_000 })
  await assert.rejects(savePhoto(b), (e: { code?: string }) => e.code === 'STALE_TS')
  assert.equal((await savePhoto(b, 1_000_000 + 60_000)).sha256.length, 64)
})

test('a seller cannot future-date a photo to block the buyer after a sale', async () => {
  const { item, owner: seller } = newItem()
  const buyer = newKp()
  const now = 50_000_000
  // the seller tries to sign 299 s ahead just before selling: refused, so it cannot pin the stored ts in the future
  await assert.rejects(savePhoto(body(item, seller, jpeg(), { ts: now + 299_000 }), now), (e: { code?: string }) => e.code === 'STALE_TS')
  // the most it can do is the allowed skew, which the buyer's upload a minute later is already past
  await savePhoto(body(item, seller, jpeg(), { ts: now + 60_000 }), now)
  items.set(item, { ...items.get(item)!, owner: addr(buyer), transferCount: 2 }) // the sale lands
  const later = now + 61_000
  assert.equal((await savePhoto(body(item, buyer, jpeg(), { ts: later }), later)).sha256.length, 64)
})
