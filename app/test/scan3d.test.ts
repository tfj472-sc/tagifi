// 3D scans on /api/photo (?op=3d-start, 3d-status, 3d-model): authorization (owner / issuer, signature, timestamp),
// photo validation and limits, rate limits, the mock service's lifecycle and GLB, the Modal adapter against an injected
// fetch (never the real service), and mode.scan3d in /api/health.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { createHash, randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { callHandler } from './_support.js'

process.env.HALISI_OFFLINE = '1'
process.env.HALISI_PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
for (const k of ['TAGIFI_3D_URL', 'TAGIFI_3D_SECRET', 'SCAN3D_PROVIDER', 'HALISI_ENABLE_SIM', 'VERCEL', 'NODE_ENV', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM'])
  delete process.env[k]

const { base58Encode } = await import('../api/_lib/util.js')
const { setItemLookup, photoMessage } = await import('../api/_lib/photo.js')
const { getStore } = await import('../api/_lib/store.js')
const scan3d = await import('../api/_lib/scan3d.js')
const { setScan3dProviderOverride } = await import('../api/_lib/integrations/registry.js')
const { createMockScan3d, mockModel, MOCK_SCAN3D_POINTS } = await import('../api/_lib/integrations/scan3d/mock.js')
const { createModalScan3d, scrubProviderText } = await import('../api/_lib/integrations/scan3d/modal.js')
const { isGlb, pointCloudGlb, readGlb } = await import('../api/_lib/integrations/scan3d/glb.js')
const { default: photoHandler } = await import('../api/photo.js')
const { default: health } = await import('../api/health.js')
const { scan3dMessage, scan3dJobKey, scan3dKey, setScan3dClock, SCAN3D_IMAGE_MAX_BYTES, SCAN3D_MODEL_MAX_BYTES, SCAN3D_BODY_LIMIT, SCAN3D_LIMITS } = scan3d
type StoredScan3d = import('../api/_lib/scan3d.js').StoredScan3d
type Scan3dProvider = import('../api/_lib/integrations/scan3d/provider.js').Scan3dProvider

// The client modules use DOM types, which the API tsconfig (node types only) does not load, so they are imported untyped.
const clientScanModule: string = '../src/lib/scan3d.ts'
const clientApiModule: string = '../src/lib/api.ts'
const clientScan = (await import(clientScanModule)) as {
  scan3dMessage(item: string, hashes: string[], ts: number): string
  signScan3d(
    item: string,
    images: Array<{ dataUrl: string; bytes: number; sha256Hex: string; mime: string }>,
    signer: { publicKey: { toBase58(): string }; signMessage: (m: Uint8Array) => Promise<Uint8Array> },
  ): Promise<Record<string, unknown>>
  SCAN3D_MIN_IMAGES: number
  SCAN3D_MAX_IMAGES: number
  SCAN3D_IMAGE_MAX_BYTES: number
  SCAN3D_BODY_LIMIT: number
  SCAN3D_IMAGE_TARGET_BYTES: number
}
const clientApi = (await import(clientApiModule)) as {
  start3dScan(b: Record<string, unknown>): Promise<{ scanId: string; status: string }>
  get3dStatus(q: { scan: string } | { item: string; bust?: string }): Promise<Record<string, unknown>>
  find3dModel(item: string): Promise<Record<string, unknown> | null>
  model3dUrl(item: string, version?: string): string
}

// ---- fixtures ----

let now = Date.now()
setScan3dClock(() => now)
const mock = createMockScan3d({ now: () => now })
setScan3dProviderOverride(mock)

type Kp = nacl.SignKeyPair
const newKp = (): Kp => nacl.sign.keyPair()
const addr = (k: Kp): string => base58Encode(k.publicKey)
const hex = (b: Buffer) => createHash('sha256').update(b).digest('hex')

const items = new Map<string, { owner: string; issuer: string; issuerApproved: boolean; transferCount: number }>()
setItemLookup(async (item) => items.get(item) ?? null)
function newItem() {
  const owner = newKp()
  const issuer = newKp()
  const item = addr(newKp())
  items.set(item, { owner: addr(owner), issuer: addr(issuer), issuerApproved: true, transferCount: 1 })
  return { item, owner, issuer }
}

const jpeg = (n = 3000): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n - 4)])
const png = (n = 3000): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(n - 8)])
const webp = (n = 3000): Buffer => {
  const b = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), randomBytes(n - 16)])
  b.writeUInt32LE(n - 8, 4)
  return b
}
type Img = { mime: string; bytes: Buffer }
const photos = (k = 4): Img[] =>
  Array.from({ length: k }, (_, i) => (i % 3 === 0 ? { mime: 'image/jpeg', bytes: jpeg() } : i % 3 === 1 ? { mime: 'image/png', bytes: png() } : { mime: 'image/webp', bytes: webp() }))
const dataUrl = (i: Img) => `data:${i.mime};base64,${i.bytes.toString('base64')}`

/** A signed 3d-start body; `over` replaces fields after signing. */
function scanBody(item: string, signer: Kp, imgs: Img[] = photos(), o: { ts?: number; hashes?: string[]; message?: string; over?: Record<string, unknown> } = {}) {
  const ts = o.ts ?? now
  const msg = o.message ?? scan3dMessage(item, o.hashes ?? imgs.map((i) => hex(i.bytes)), ts)
  const signature = Buffer.from(nacl.sign.detached(Buffer.from(msg, 'utf8'), signer.secretKey)).toString('base64')
  return { item, images: imgs.map(dataUrl), ts, signer: addr(signer), signature, ...(o.over ?? {}) }
}

/** The order of the Ed25519 group. */
const ED25519_L = 2n ** 252n + 27742317777372353535851937790883648493n
/** (R, S + k*L): another encoding of the same Ed25519 signature (S is little-endian in bytes 32..63). */
function malleate(sig: Buffer, k: bigint): Buffer {
  let s = 0n
  for (let i = 63; i >= 32; i--) s = (s << 8n) | BigInt(sig[i])
  s += k * ED25519_L
  assert.ok(s < 2n ** 256n)
  const out = Buffer.from(sig)
  for (let i = 32; i < 64; i++) {
    out[i] = Number(s & 0xffn)
    s >>= 8n
  }
  return out
}

let ipN = 0
const freshIp = () => `10.77.${Math.floor(++ipN / 250)}.${ipN % 250}`

interface Res {
  status: number
  headers: Record<string, string>
  bytes: Buffer
  text: string
  json: Record<string, unknown> & { ok?: boolean; code?: string; error?: string }
}
/** Call the real /api/photo handler with a fake Node request / response (binary-safe). */
async function call(o: { method?: string; path: string; json?: unknown; raw?: string; headers?: Record<string, string>; ip?: string }): Promise<Res> {
  const raw = o.raw ?? (o.json === undefined ? undefined : JSON.stringify(o.json))
  const req = Object.assign(Readable.from(raw === undefined ? [] : [Buffer.from(raw)]), {
    method: o.method ?? (raw === undefined ? 'GET' : 'POST'),
    url: o.path,
    headers: { host: 'tagifi.example', ...(raw !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.headers ?? {}) },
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
  const text = isJson ? res.body.toString('utf8') : ''
  return { status: res.statusCode, headers, bytes: res.body, text, json: isJson ? JSON.parse(text) : {} }
}
const start = (b: unknown, ip?: string) => call({ path: '/api/photo?op=3d-start', json: b, ip })
const status = (q: string, headers: Record<string, string> = {}) => call({ path: `/api/photo?op=3d-status&${q}`, headers })
const getModel = (path: string, headers: Record<string, string> = {}) => call({ path, headers })
const code = (c: string) => (e: { code?: string }) => e.code === c

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T | Promise<T>): Promise<T> {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]
  else process.env[k] = v
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

/** Start a scan with the current override and run the clock until it is done. */
async function finishedScan(item: string, owner: Kp): Promise<Record<string, unknown>> {
  const s = await start(scanBody(item, owner))
  assert.equal(s.status, 200, s.text)
  now += 6000
  const st = await status(`scan=${s.json.scanId}`)
  assert.equal(st.json.status, 'done', st.text)
  return st.json
}

// ---- the mock service, end to end ----

test('mock: an owner scan goes queued -> running -> done, and the model is a valid GLB with the stored sha256', async () => {
  const { item, owner } = newItem()
  const imgs = photos(4)
  const s = await start(scanBody(item, owner, imgs))
  assert.equal(s.status, 200, s.text)
  assert.equal(s.json.ok, true)
  assert.match(String(s.json.scanId), /^[0-9a-f]{32}$/)
  assert.equal(s.json.status, 'queued')
  const scanId = String(s.json.scanId)

  // server-side record: the provider's job id stays there, with the signer and the image hashes
  const rec = (await getStore().get<StoredScan3d>(scan3dJobKey(scanId)))!
  assert.equal(rec.item, item)
  assert.equal(rec.by, addr(owner))
  assert.equal(rec.role, 'owner')
  assert.deepEqual(rec.imageHashes, imgs.map((i) => hex(i.bytes)))
  assert.match(rec.jobId, /^mock-/)
  assert.equal((await getStore().get<{ latest: string }>(scan3dKey(item)))!.latest, scanId)

  const q0 = await status(`scan=${scanId}`)
  assert.equal(q0.status, 200)
  assert.equal(q0.json.status, 'queued')
  assert.equal(q0.headers['cache-control'], 'no-store')
  now += 2500
  const q1 = await status(`scan=${scanId}`)
  assert.equal(q1.json.status, 'running')
  now += 1000 // under the 2 s poll interval: the stored status, no provider call
  assert.equal((await status(`scan=${scanId}`)).json.status, 'running')
  now += 2600
  const done = await status(`scan=${scanId}`)
  assert.equal(done.json.status, 'done', done.text)
  const sha = String(done.json.sha256)
  assert.match(sha, /^[0-9a-f]{64}$/)
  assert.equal(done.json.points, MOCK_SCAN3D_POINTS)
  assert.equal(done.json.images, 4)
  assert.equal(done.json.simulated, true)
  assert.equal(done.json.createdAt, rec.createdAt)
  assert.equal(typeof done.json.finishedAt, 'number')
  assert.equal(done.json.modelPath, `/api/photo?op=3d-model&item=${item}&v=${sha}`)
  assert.equal(done.headers['cache-control'], 'public, max-age=30')
  for (const r of [s, q0, q1, done]) assert.ok(!r.text.includes(rec.jobId), 'the provider job id never leaves the server')

  // by item: the same scan
  const byItem = await status(`item=${item}`)
  assert.equal(byItem.json.scanId, scanId)
  assert.equal(byItem.json.latest, undefined)

  // the model
  const m = await getModel(String(done.json.modelPath))
  assert.equal(m.status, 200)
  assert.equal(m.headers['content-type'], 'model/gltf-binary')
  assert.equal(m.headers['cache-control'], 'public, max-age=86400')
  assert.equal(m.headers['etag'], `"${sha}"`)
  assert.equal(m.headers['x-content-type-options'], 'nosniff')
  assert.equal(m.headers['content-length'], String(m.bytes.length))
  assert.equal(m.bytes.length, done.json.bytes)
  assert.equal(hex(m.bytes), sha)
  assert.ok(isGlb(m.bytes))
  const { json, bin } = readGlb(m.bytes)
  const acc = json.accessors as Array<{ count: number; type: string; componentType: number; min?: number[]; max?: number[]; normalized?: boolean }>
  const prim = (json.meshes as Array<{ primitives: Array<{ mode: number; attributes: Record<string, number> }> }>)[0].primitives[0]
  assert.equal(prim.mode, 0) // POINTS
  assert.deepEqual(Object.keys(prim.attributes).sort(), ['COLOR_0', 'POSITION'])
  assert.equal(acc[prim.attributes.POSITION].count, MOCK_SCAN3D_POINTS)
  assert.equal(acc[prim.attributes.POSITION].type, 'VEC3')
  assert.equal(acc[prim.attributes.COLOR_0].type, 'VEC4')
  assert.equal(acc[prim.attributes.COLOR_0].normalized, true)
  assert.equal(bin!.length, MOCK_SCAN3D_POINTS * 16)
  for (let i = 0; i < MOCK_SCAN3D_POINTS * 3; i++) {
    const v = bin!.readFloatLE(i * 4)
    assert.ok(Number.isFinite(v) && v >= acc[0].min![i % 3] && v <= acc[0].max![i % 3])
  }

  // conditional GET: no provider fetch, no body
  const c = await getModel(String(done.json.modelPath), { 'if-none-match': `"${sha}"` })
  assert.equal(c.status, 304)
  assert.equal(c.bytes.length, 0)
  assert.equal(c.headers['etag'], `"${sha}"`)
  // unversioned and outdated URLs are cached briefly (a new scan replaces the item's model)
  assert.equal((await getModel(`/api/photo?op=3d-model&item=${item}`)).headers['cache-control'], 'public, max-age=300')
  assert.equal((await getModel(`/api/photo?op=3d-model&item=${item}&v=${'0'.repeat(64)}`)).headers['cache-control'], 'public, max-age=60')
  assert.deepEqual((await getModel(`/api/photo?op=3d-model&scan=${scanId}`)).bytes, m.bytes)
})

test('mock: the model is deterministic per job (so its sha256 is stable) and differs between jobs', () => {
  const a = mockModel('mock-abc-' + 'a'.repeat(32))
  assert.deepEqual(mockModel('mock-abc-' + 'a'.repeat(32)), a)
  assert.notDeepEqual(mockModel('mock-abc-' + 'b'.repeat(32)), a)
  assert.ok(a.length < 200 * 1024, `${a.length} bytes`)
})

test('GLB writer: 4-byte aligned chunks, exact length, min / max; the reader refuses malformed files', () => {
  const g = pointCloudGlb([0, 0, 0, 1, 2, 3, -1, 0.5, 2], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255])
  assert.equal(g.readUInt32LE(8), g.length)
  assert.equal(g.length % 4, 0)
  assert.equal(g.readUInt32LE(12) % 4, 0)
  const { json, bin } = readGlb(g)
  const acc = json.accessors as Array<{ min: number[]; max: number[]; count: number }>
  assert.deepEqual(acc[0].min, [-1, 0, 0])
  assert.deepEqual(acc[0].max, [1, 2, 3])
  assert.equal(acc[0].count, 3)
  assert.equal(bin!.length, 3 * 16)
  assert.equal((json.asset as { version: string }).version, '2.0')
  assert.equal(isGlb(g.subarray(0, g.length - 4)), false)
  assert.equal(isGlb(Buffer.from('not a glb at all, really not')), false)
  assert.throws(() => pointCloudGlb([0, 0], [0, 0, 0, 0]))
  assert.throws(() => pointCloudGlb([0, 0, NaN], [0, 0, 0, 0]))
})

// ---- authorization ----

test('authorization: the owner or the approved issuer (until the first transfer) only; forged, tampered and replayed signatures are refused', async () => {
  const a = newItem()
  const stranger = newKp()
  const r1 = await start(scanBody(a.item, stranger))
  assert.equal(r1.status, 403)
  assert.equal(r1.json.code, 'NOT_ALLOWED')
  // names the owner as signer, signed by someone else
  const forged = await start(scanBody(a.item, stranger, photos(), { over: { signer: addr(a.owner) } }))
  assert.equal(forged.status, 401)
  assert.equal(forged.json.code, 'BAD_SIGNATURE')
  // signed over other photos, another order, another item, another time
  const imgs = photos(3)
  const good = scanBody(a.item, a.owner, imgs)
  assert.equal((await start({ ...good, images: [...good.images].reverse() })).json.code, 'BAD_SIGNATURE')
  assert.equal((await start({ ...good, images: photos(3).map(dataUrl) })).json.code, 'BAD_SIGNATURE')
  assert.equal((await start({ ...good, ts: good.ts + 1 })).json.code, 'BAD_SIGNATURE')
  const other = newItem()
  assert.equal((await start({ ...good, item: other.item })).json.code, 'BAD_SIGNATURE')
  const sig = Buffer.from(good.signature, 'base64')
  sig[5] ^= 1
  assert.equal((await start({ ...good, signature: sig.toString('base64') })).json.code, 'BAD_SIGNATURE')
  assert.equal((await start({ ...good, signature: 'AAAA' })).status, 400)
  // a photo-upload signature is not a 3D signature (domain separation)
  const photoSig = scanBody(a.item, a.owner, imgs, { message: photoMessage(a.item, hex(imgs[0].bytes), now) })
  assert.equal((await start(photoSig)).json.code, 'BAD_SIGNATURE')

  const ok = await start(good)
  assert.equal(ok.status, 200, ok.text)
  // the same signed request again: refused before anything else
  const replay = await start(good)
  assert.equal(replay.status, 409)
  assert.equal(replay.json.code, 'REPLAY')
  // the same signature re-encoded as (R, S + k*L): tweetnacl still verifies it, the API refuses it and starts nothing
  // the used request is remembered by what was signed (signer and message), not by the signature's bytes
  const msg = Buffer.from(scan3dMessage(a.item, imgs.map((i) => hex(i.bytes)), good.ts), 'utf8')
  assert.equal(await getStore().get(`scan3dsig:${hex(Buffer.concat([Buffer.from(a.owner.publicKey), msg]))}`), good.ts)
  const latestBefore = (await getStore().get<{ latest: string }>(scan3dKey(a.item)))?.latest
  for (const k of [1n, 2n]) {
    const mall = malleate(Buffer.from(good.signature, 'base64'), k)
    assert.ok(nacl.sign.detached.verify(msg, mall, a.owner.publicKey), 'the malleated signature verifies in tweetnacl')
    const r = await start({ ...good, signature: mall.toString('base64') })
    assert.equal(r.status, 400, r.text)
    assert.equal(r.json.code, 'BAD_SIGNATURE')
  }
  assert.equal((await getStore().get<{ latest: string }>(scan3dKey(a.item)))?.latest, latestBefore)

  // the issuer may scan a new item, until it first changes hands, and only while approved
  const b = newItem()
  assert.equal((await start(scanBody(b.item, b.issuer))).status, 200)
  const c = newItem()
  items.set(c.item, { ...items.get(c.item)!, transferCount: 2 })
  assert.equal((await start(scanBody(c.item, c.issuer))).json.code, 'NOT_ALLOWED')
  assert.equal((await start(scanBody(c.item, c.owner))).status, 200)
  const d = newItem()
  items.set(d.item, { ...items.get(d.item)!, issuerApproved: false })
  assert.equal((await start(scanBody(d.item, d.issuer))).json.code, 'NOT_ALLOWED')
  // unknown and malformed items
  const unknown = addr(newKp())
  assert.equal((await start(scanBody(unknown, a.owner))).json.code, 'NO_ITEM')
  assert.equal((await start(scanBody('xyz', a.owner))).json.code, 'BAD_ITEM')
  assert.equal((await start({ ...good, signer: 'nope' })).json.code, 'BAD_SIGNER')
})

test('authorization: stale, future and malformed timestamps are refused (same window as photos)', async () => {
  const { item, owner } = newItem()
  const old = await start(scanBody(item, owner, photos(), { ts: now - 6 * 60_000 }))
  assert.equal(old.status, 400)
  assert.equal(old.json.code, 'STALE_TS')
  assert.match(String(old.json.error), /3D scan signature has expired/)
  assert.equal((await start(scanBody(item, owner, photos(), { ts: now + 2 * 60_000 }))).json.code, 'STALE_TS')
  assert.equal((await start({ ...scanBody(item, owner), ts: String(now) })).json.code, 'BAD_TS')
  assert.equal((await start(scanBody(item, owner, photos(), { ts: now - 4 * 60_000 }))).status, 200) // inside 5 min
})

// ---- photo validation and limits ----

test('photos: 2..8 JPEG / PNG / WebP data URLs, each <= 600 KB, all different; the body limit is 4 MB', async () => {
  const { item, owner } = newItem()
  const one = await start(scanBody(item, owner, photos(1)))
  assert.equal(one.status, 400)
  assert.equal(one.json.code, 'BAD_IMAGE_COUNT')
  assert.equal((await start(scanBody(item, owner, photos(9)))).json.code, 'BAD_IMAGE_COUNT')
  assert.equal((await start({ ...scanBody(item, owner), images: 'data:image/jpeg;base64,/9j/' })).json.code, 'BAD_IMAGE_COUNT')

  const big = await start(scanBody(item, owner, [{ mime: 'image/jpeg', bytes: jpeg(SCAN3D_IMAGE_MAX_BYTES + 1) }, { mime: 'image/png', bytes: png() }]))
  assert.equal(big.status, 413)
  assert.equal(big.json.code, 'IMAGE_TOO_LARGE')
  assert.match(String(big.json.error), /Photo 1 is too large/)

  const gif = { mime: 'image/png', bytes: Buffer.concat([Buffer.from('GIF89a'), randomBytes(500)]) }
  for (const bad of [
    [{ mime: 'image/jpeg', bytes: jpeg() }, gif], // GIF bytes declared as PNG
    [{ mime: 'image/webp', bytes: jpeg() }, { mime: 'image/png', bytes: png() }], // JPEG bytes declared as WebP
    [{ mime: 'image/svg+xml', bytes: Buffer.from('<svg/>') }, { mime: 'image/png', bytes: png() }],
    [{ mime: 'image/gif', bytes: gif.bytes }, { mime: 'image/png', bytes: png() }],
  ]) {
    const r = await start(scanBody(item, owner, bad))
    assert.equal(r.status, 400, JSON.stringify(bad.map((b) => b.mime)))
    assert.equal(r.json.code, 'BAD_IMAGE')
  }
  const same = jpeg()
  const dup = await start(scanBody(item, owner, [{ mime: 'image/jpeg', bytes: same }, { mime: 'image/png', bytes: png() }, { mime: 'image/jpeg', bytes: same }]))
  assert.equal(dup.json.code, 'BAD_IMAGE')
  assert.match(String(dup.json.error), /Photo 3 is the same as an earlier one/)
  assert.equal((await start({ ...scanBody(item, owner), images: ['data:image/jpeg;base64,/9j/4AAQ*', dataUrl({ mime: 'image/png', bytes: png() })] })).json.code, 'BAD_IMAGE')
  assert.equal((await start({ ...scanBody(item, owner), images: [42, dataUrl({ mime: 'image/png', bytes: png() })] })).json.code, 'BAD_IMAGE')

  // 4 MB body: two 600 KB photos fit, eight of them do not (refused before parsing, also by a declared Content-Length)
  const max = await start(scanBody(item, owner, [{ mime: 'image/jpeg', bytes: jpeg(SCAN3D_IMAGE_MAX_BYTES) }, { mime: 'image/webp', bytes: webp(SCAN3D_IMAGE_MAX_BYTES) }]))
  assert.equal(max.status, 200, max.text)
  const { item: item2, owner: owner2 } = newItem()
  const huge = scanBody(item2, owner2, Array.from({ length: 8 }, () => ({ mime: 'image/jpeg', bytes: jpeg(SCAN3D_IMAGE_MAX_BYTES - 1000) })))
  assert.ok(JSON.stringify(huge).length > SCAN3D_BODY_LIMIT)
  const tooBig = await start(huge)
  assert.equal(tooBig.status, 413)
  assert.equal(tooBig.json.code, 'TOO_LARGE')
  const declared = await call({ path: '/api/photo?op=3d-start', json: scanBody(item2, owner2), headers: { 'content-length': String(SCAN3D_BODY_LIMIT + 1) } })
  assert.equal(declared.json.code, 'TOO_LARGE')
  // the photo upload keeps its own 256 KB limit, and op-less GET / POST still serve photos
  assert.equal((await call({ path: '/api/photo', json: { pad: 'a'.repeat(300 * 1024) } })).json.code, 'TOO_LARGE')
  assert.equal((await call({ path: `/api/photo?item=${item}` })).json.code, 'NO_PHOTO')
  assert.equal((await call({ path: '/api/photo?op=nope' })).json.code, 'UNKNOWN_OP')
  assert.equal((await call({ method: 'POST', path: '/api/photo?op=3d-status', json: {} })).status, 405)
  assert.equal((await call({ path: '/api/photo?op=3d-start' })).status, 405)
  assert.equal((await call({ path: '/api/photo?op=3d-start', raw: 'x', headers: { 'content-type': 'text/plain' } })).json.code, 'BAD_CONTENT_TYPE')
  assert.equal((await call({ path: `/api/photo?op=3d-status&item=${item}`, headers: { origin: 'https://evil.example' } })).json.code, 'BAD_ORIGIN')
})

// ---- the Modal adapter (injected fetch; the real service is never called) ----

const BASE = 'https://secret-workspace--tagifi-3d-api.modal.run'
const HOST = 'secret-workspace--tagifi-3d-api.modal.run'
const SECRET = 'test-bearer-not-a-real-secret'
interface Seen {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  redirect?: string
  signal?: unknown
}
/** A stand-in for modal/vggt_service.py. `next` lets a test replace one route's answer. */
function fakeModal() {
  const seen: Seen[] = []
  const jobs = new Map<string, { polls: number; glb: Buffer }>()
  const state: {
    start?: () => Response | Promise<Response>
    status?: (id: string) => Response | Promise<Response>
    model?: (id: string) => Response | Promise<Response>
    doneAfterPolls: number
  } = { doneAfterPolls: 2 }
  const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } })
  const f = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    seen.push({ url, method: init.method ?? 'GET', headers, body: typeof init.body === 'string' ? init.body : undefined, redirect: init.redirect, signal: init.signal })
    if (url === `${BASE}/jobs` && init.method === 'POST') {
      if (state.start) return state.start()
      if (headers.authorization !== `Bearer ${SECRET}`) return json({ detail: 'unauthorized' }, 401)
      const id = randomBytes(16).toString('hex')
      jobs.set(id, { polls: 0, glb: mockModel(`modal-${id}`, 800) })
      return json({ jobId: id, status: 'queued' })
    }
    let m = /\/jobs\/([0-9a-f]{32})$/.exec(url)
    if (m) {
      if (state.status) return state.status(m[1])
      if (headers.authorization !== `Bearer ${SECRET}`) return json({ detail: 'unauthorized' }, 401)
      const j = jobs.get(m[1])
      if (!j) return json({ detail: 'no such job' }, 404)
      j.polls++
      if (j.polls < state.doneAfterPolls) return json({ status: 'running', count: 4 })
      return json({ status: 'done', sha256: hex(j.glb), bytes: j.glb.length, points: 800, count: 4 })
    }
    m = /\/models\/([0-9a-f]{32})\.glb$/.exec(url)
    if (m) {
      if (state.model) return state.model(m[1])
      const j = jobs.get(m[1])
      if (!j) return json({ detail: 'not ready' }, 404)
      return new Response(new Uint8Array(j.glb), { status: 200, headers: { 'content-type': 'model/gltf-binary', 'content-length': String(j.glb.length) } })
    }
    return json({ detail: 'Not Found' }, 404)
  }
  return { fetch: f as typeof fetch, seen, jobs, state }
}
function useModal() {
  const fm = fakeModal()
  setScan3dProviderOverride(createModalScan3d({ fetch: fm.fetch, config: () => ({ base: BASE, secret: SECRET }) }))
  return fm
}
const leaks = (text: string) => [BASE, HOST, 'modal.run', SECRET].filter((s) => text.includes(s))

test('modal: request shape, bearer header, polling, the model streamed through TagiFi; the URL and job id never reach a response', async (t) => {
  const fm = useModal()
  const errors: unknown[] = []
  t.mock.method(console, 'error', (...a: unknown[]) => void errors.push(a))
  t.after(() => setScan3dProviderOverride(mock))
  const { item, owner } = newItem()
  const imgs = photos(5)
  const s = await start(scanBody(item, owner, imgs))
  assert.equal(s.status, 200, s.text)
  const post = fm.seen.find((x) => x.method === 'POST')!
  assert.equal(post.url, `${BASE}/jobs`)
  assert.equal(post.headers.authorization, `Bearer ${SECRET}`)
  assert.equal(post.headers['content-type'], 'application/json')
  assert.equal(post.redirect, 'error')
  assert.ok(post.signal, 'every provider request has a timeout')
  // raw base64 (the service decodes it as is), in the signed order
  assert.deepEqual(JSON.parse(post.body!), { images: imgs.map((i) => i.bytes.toString('base64')) })
  const jobId = [...fm.jobs.keys()][0]
  assert.equal((await getStore().get<StoredScan3d>(scan3dJobKey(String(s.json.scanId))))!.jobId, jobId)
  assert.equal((await getStore().get<StoredScan3d>(scan3dJobKey(String(s.json.scanId))))!.provider, 'modal')

  now += 2100
  const r1 = await status(`scan=${s.json.scanId}`)
  assert.equal(r1.json.status, 'running')
  assert.equal(r1.json.simulated, false)
  const get1 = fm.seen.find((x) => x.url.includes('/jobs/'))!
  assert.equal(get1.url, `${BASE}/jobs/${jobId}`)
  assert.equal(get1.headers.authorization, `Bearer ${SECRET}`)
  now += 2100
  const r2 = await status(`item=${item}`)
  assert.equal(r2.json.status, 'done', r2.text)
  assert.equal(r2.json.points, 800)
  const m = await getModel(String(r2.json.modelPath))
  assert.equal(m.status, 200)
  assert.deepEqual(m.bytes, fm.jobs.get(jobId)!.glb)
  const dl = fm.seen.find((x) => x.url.endsWith('.glb'))!
  assert.equal(dl.url, `${BASE}/models/${jobId}.glb`)
  assert.equal(dl.headers.authorization, undefined, 'the model download needs no bearer token')

  for (const r of [s, r1, r2]) {
    assert.deepEqual(leaks(r.text), [])
    assert.ok(!r.text.includes(jobId))
  }
  assert.deepEqual(leaks(JSON.stringify(m.headers)), [])
  assert.equal(errors.length, 0)
})

test('modal: errors are mapped to API errors without the URL; a sha256 mismatch or a non-GLB is refused', async (t) => {
  const fm = useModal()
  const errors: unknown[] = []
  t.mock.method(console, 'error', (...a: unknown[]) => void errors.push(a))
  t.after(() => setScan3dProviderOverride(mock))
  const tryStart = async () => {
    const { item, owner } = newItem()
    return start(scanBody(item, owner))
  }
  fm.state.start = () => {
    throw new TypeError(`fetch failed: getaddrinfo ENOTFOUND ${HOST}`)
  }
  let r = await tryStart()
  assert.equal(r.status, 503)
  assert.equal(r.json.code, 'SCAN3D_UNAVAILABLE')
  assert.deepEqual(leaks(r.text), [])
  fm.state.start = () => new Response('{"detail":"unauthorized"}', { status: 401 })
  r = await tryStart()
  assert.equal(r.status, 502)
  assert.equal(r.json.code, 'SCAN3D_ERROR')
  assert.match(String(r.json.error), /TAGIFI_3D_SECRET/) // the variable's name, never its value
  assert.deepEqual(leaks(r.text), [])
  fm.state.start = () => new Response('oops', { status: 500 })
  assert.equal((await tryStart()).json.code, 'SCAN3D_UNAVAILABLE')
  fm.state.start = () => new Response('{"detail":"image too large"}', { status: 413 })
  assert.equal((await tryStart()).json.code, 'SCAN3D_ERROR')
  fm.state.start = () => new Response(`{"jobId":"../../${HOST}","status":"queued"}`, { status: 200 })
  r = await tryStart()
  assert.equal(r.json.code, 'SCAN3D_ERROR')
  assert.deepEqual(leaks(r.text), [])
  fm.state.start = () => new Response('not json', { status: 200 })
  assert.equal((await tryStart()).json.code, 'SCAN3D_ERROR')
  fm.state.start = undefined

  // the job's own error text is shown, scrubbed of URLs and the host
  const { item, owner } = newItem()
  const s = await start(scanBody(item, owner))
  fm.state.status = () => new Response(JSON.stringify({ status: 'error', error: `no confident points: see ${BASE}/logs on ${HOST} (${SECRET})` }), { status: 200 })
  now += 2100
  r = await status(`scan=${s.json.scanId}`)
  assert.equal(r.json.status, 'error')
  assert.match(String(r.json.error), /^no confident points/)
  assert.deepEqual(leaks(r.text), [])
  const failed = await getModel(`/api/photo?op=3d-model&scan=${s.json.scanId}`)
  assert.equal(failed.status, 409)
  assert.equal(failed.json.code, 'SCAN3D_FAILED')
  assert.equal(failed.headers['cache-control'], 'no-store')
  fm.state.status = undefined

  // a transient status failure keeps the last status; a lost job ends the scan
  const b = newItem()
  const s2 = await start(scanBody(b.item, b.owner))
  fm.state.status = () => {
    throw new Error(`socket hang up ${BASE}`)
  }
  now += 2100
  assert.equal((await status(`scan=${s2.json.scanId}`)).json.status, 'queued')
  fm.state.status = () => new Response('{"detail":"no such job"}', { status: 404 })
  now += 2100
  r = await status(`scan=${s2.json.scanId}`)
  assert.equal(r.json.status, 'error')
  assert.match(String(r.json.error), /no longer has this job/)
  fm.state.status = undefined

  // done, but the downloaded bytes are not the model the service reported
  const c = newItem()
  const s3 = await start(scanBody(c.item, c.owner))
  fm.state.doneAfterPolls = 1
  now += 2100
  const done = await status(`scan=${s3.json.scanId}`)
  assert.equal(done.json.status, 'done')
  fm.state.model = () => new Response(new Uint8Array(mockModel('another job', 800)), { status: 200 })
  r = await getModel(String(done.json.modelPath))
  assert.equal(r.status, 502)
  assert.equal(r.json.code, 'SCAN3D_INTEGRITY')
  assert.equal(r.headers['etag'], undefined, 'an error carries no cache headers')
  assert.equal(r.headers['cache-control'], 'no-store')
  assert.equal(r.headers['vercel-cdn-cache-control'], undefined)
  // the sha256 matches but the bytes are not a GLB
  const garbage = randomBytes(1000)
  const d = newItem()
  const s4 = await start(scanBody(d.item, d.owner))
  fm.state.status = () => new Response(JSON.stringify({ status: 'done', sha256: hex(garbage), bytes: garbage.length, points: 1 }), { status: 200 })
  fm.state.model = () => new Response(new Uint8Array(garbage), { status: 200 })
  now += 2100
  await status(`scan=${s4.json.scanId}`)
  assert.equal((await getModel(`/api/photo?op=3d-model&scan=${s4.json.scanId}`)).json.code, 'SCAN3D_INTEGRITY')
  // the download fails
  fm.state.model = () => {
    throw new Error(`ECONNRESET ${HOST}`)
  }
  r = await getModel(`/api/photo?op=3d-model&scan=${s4.json.scanId}`)
  assert.equal(r.json.code, 'SCAN3D_UNAVAILABLE')
  assert.deepEqual(leaks(r.text), [])
  fm.state.status = undefined
  fm.state.model = undefined
  fm.state.doneAfterPolls = 2

  // a reported model over the 4 MB response limit is never fetched
  const e = newItem()
  const s5 = await start(scanBody(e.item, e.owner))
  fm.state.status = () => new Response(JSON.stringify({ status: 'done', sha256: 'a'.repeat(64), bytes: SCAN3D_MODEL_MAX_BYTES + 1, points: 1 }), { status: 200 })
  now += 2100
  r = await status(`scan=${s5.json.scanId}`)
  assert.equal(r.json.status, 'error')
  assert.match(String(r.json.error), /too large/)
  fm.state.status = () => new Response(JSON.stringify({ status: 'done', sha256: 'not-hex', bytes: 10 }), { status: 200 })
  const f = newItem()
  const s6 = await start(scanBody(f.item, f.owner))
  now += 2100
  assert.match(String((await status(`scan=${s6.json.scanId}`)).json.error), /invalid result/)
  fm.state.status = undefined
  assert.equal(errors.length, 0, 'nothing reached console.error (which could log a URL)')
})

test('modal adapter: the download is capped by Content-Length and while streaming; scrubbing removes URLs, host and secret', async () => {
  const cfg = { base: BASE, secret: SECRET }
  const id = 'a'.repeat(32)
  const big = (headers: Record<string, string>) =>
    createModalScan3d({ fetch: (async () => new Response(new Uint8Array(2000), { status: 200, headers })) as typeof fetch, config: () => cfg })
  await assert.rejects(big({ 'content-length': '2000' }).fetchModel(id, 1000), code('MODEL_TOO_LARGE'))
  const chunked = createModalScan3d({
    fetch: (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(400))
            c.close()
          },
        }),
        { status: 200 },
      )) as typeof fetch,
    config: () => cfg,
  })
  await assert.rejects(chunked.fetchModel(id, 1000), code('MODEL_TOO_LARGE'))
  assert.equal((await chunked.fetchModel(id, 5000)).length, 2000)
  // job ids are checked before a URL is built
  await assert.rejects(chunked.status('../../x'), code('SCAN3D_ERROR'))
  // not configured: 503, no request
  let called = false
  const off = createModalScan3d({ fetch: (async () => ((called = true), new Response('{}'))) as typeof fetch, config: () => null })
  await assert.rejects(off.start([]), code('SCAN3D_DISABLED'))
  assert.equal(called, false)
  const s = scrubProviderText(`boom ${BASE}/jobs at ${HOST} with ${SECRET} and http://10.0.0.1:8000/x\n\ttrace in secret-workspace's app`, cfg)
  assert.deepEqual(leaks(s), [])
  assert.ok(!s.includes('secret-workspace'), s)
  assert.ok(!s.includes('10.0.0.1') && !s.includes('\n'))
  assert.equal(scrubProviderText(42, cfg), '')
})

// ---- rate limits ----

test('rate limits (Modal): per IP 6 / hour and per item 3 / hour and 10 / day, counted only for authorized requests; a server-wide daily cap', async (t) => {
  const fm = useModal()
  fm.state.doneAfterPolls = 1 // every job is done by the next poll, so the in-progress rule never blocks here
  t.after(() => setScan3dProviderOverride(mock))
  const L = SCAN3D_LIMITS.modal
  assert.deepEqual(L, { ipPerHour: 6, itemPerHour: 3, itemPerDay: 10, globalPerDay: 100 })
  const store = getStore()

  // per item per hour, from different IPs
  const a = newItem()
  for (let i = 0; i < L.itemPerHour; i++) {
    now += 2100
    assert.equal((await start(scanBody(a.item, a.owner))).status, 200)
  }
  now += 2100
  let r = await start(scanBody(a.item, a.owner))
  assert.equal(r.status, 429)
  assert.equal(r.json.code, 'RATE_LIMITED')
  assert.match(String(r.json.error), /this hour/)

  // per item per day (the hourly window is reset by hand: the store's TTLs run on the real clock)
  const b = newItem()
  for (let i = 0; i < L.itemPerDay; i++) {
    if (i % L.itemPerHour === 0) await store.del(`rl:scan3d-item-h:${b.item}`)
    now += 2100
    assert.equal((await start(scanBody(b.item, b.owner))).status, 200, `scan ${i + 1}`)
  }
  await store.del(`rl:scan3d-item-h:${b.item}`)
  now += 2100
  r = await start(scanBody(b.item, b.owner))
  assert.equal(r.status, 429)
  assert.match(String(r.json.error), /today/)

  // per IP: refused attempts (a stranger, a bad signature) do not use up the network's scans
  const ip = freshIp()
  const stranger = newKp()
  for (let i = 0; i < 8; i++) {
    const c = newItem()
    assert.equal((await start(scanBody(c.item, stranger), ip)).json.code, 'NOT_ALLOWED')
  }
  for (let i = 0; i < L.ipPerHour; i++) {
    const c = newItem()
    assert.equal((await start(scanBody(c.item, c.owner), ip)).status, 200)
  }
  const c = newItem()
  r = await start(scanBody(c.item, c.owner), ip)
  assert.equal(r.status, 429)
  assert.match(String(r.json.error), /network/)

  // an IPv6 client counts by its /64: a new address in the same /64 for every scan does not help, another /64 does
  for (let i = 0; i < L.ipPerHour; i++) {
    const e = newItem()
    assert.equal((await start(scanBody(e.item, e.owner), `2001:db8:3d:1:${i.toString(16)}::${i + 1}`)).status, 200)
  }
  const e = newItem()
  r = await start(scanBody(e.item, e.owner), '2001:0db8:003d:0001:ffff:eeee:dddd:cccc')
  assert.equal(r.status, 429)
  assert.match(String(r.json.error), /network/)
  assert.equal((await start(scanBody(e.item, e.owner), '2001:db8:3d:2::1')).status, 200)

  // ... but every attempt counts toward a coarse per-IP limit
  const ip2 = freshIp()
  const codes: Array<string | undefined> = []
  for (let i = 0; i < 31; i++) codes.push((await start({ item: 'x' }, ip2)).json.code)
  assert.deepEqual(codes.slice(0, 30), Array(30).fill('BAD_ITEM'))
  assert.equal(codes[30], 'RATE_LIMITED')
  // ... per IPv6 /64 as well
  const v6: Array<string | undefined> = []
  for (let i = 0; i < 31; i++) v6.push((await start({ item: 'x' }, `2001:db8:3d:7::${(i + 1).toString(16)}`)).json.code)
  assert.deepEqual(v6.slice(0, 30), Array(30).fill('BAD_ITEM'))
  assert.equal(v6[30], 'RATE_LIMITED')

  // server-wide per day
  const prev = await store.get<number>('rl:scan3d-all-d')
  await store.set('rl:scan3d-all-d', L.globalPerDay, 86400)
  const d = newItem()
  r = await start(scanBody(d.item, d.owner))
  assert.equal(r.status, 429)
  assert.match(String(r.json.error), /daily limit/)
  await store.set('rl:scan3d-all-d', prev ?? 0, 86400)
  const calls = fm.seen.filter((x) => x.method === 'POST').length
  assert.equal(calls, L.itemPerHour + L.itemPerDay + 2 * L.ipPerHour + 1, 'refused requests never reached the service')
})

test('ipNetwork: IPv4 as is, IPv6 by its /64 in one spelling, IPv4-mapped as IPv4, unreadable text unchanged', async () => {
  const { ipNetwork } = await import('../api/_lib/http.js')
  assert.equal(ipNetwork('10.1.2.3'), '10.1.2.3')
  for (const a of ['2001:db8:1:2:aaaa::1', '2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee', '[2001:db8:1:2::5]', '2001:db8:1:2::', ' 2001:db8:1:2::9%en0 '])
    assert.equal(ipNetwork(a), '2001:db8:1:2::/64', a)
  assert.equal(ipNetwork('2001:db8::5'), ipNetwork('2001:db8:0:0:1::'))
  assert.notEqual(ipNetwork('2001:db8:1:2::1'), ipNetwork('2001:db8:1:3::1'))
  assert.equal(ipNetwork('::ffff:10.9.8.7'), '10.9.8.7')
  assert.equal(ipNetwork('0:0:0:0:0:ffff:10.9.8.7'), '10.9.8.7')
  for (const junk of ['unknown', '1::2::3', '1:2:3:4:5:6:7:8:9', 'zz::1', '64:ff9b::1.2.3.4']) assert.equal(ipNetwork(junk), junk)
})

// ---- status, the item's current model, in-progress and stale scans ----

test('status: an item shows its newest finished model while a newer scan runs or fails; one scan at a time; stale scans end', async () => {
  const { item, owner } = newItem()
  const first = await finishedScan(item, owner)
  const firstModel = await getModel(String(first.modelPath))
  assert.equal(firstModel.status, 200)

  // a second scan: while it runs, the item still shows the first model, and a third scan is refused
  const s2 = await start(scanBody(item, owner))
  assert.equal(s2.status, 200)
  const busy = await start(scanBody(item, owner))
  assert.equal(busy.status, 409)
  assert.equal(busy.json.code, 'SCAN3D_IN_PROGRESS')
  const mid = await status(`item=${item}`)
  assert.equal(mid.json.scanId, first.scanId)
  assert.equal(mid.json.status, 'done')
  assert.deepEqual(mid.json.latest, { scanId: s2.json.scanId, status: 'queued' })
  assert.equal(mid.headers['cache-control'], 'no-store') // the newer scan is still running
  const running = await getModel(`/api/photo?op=3d-model&scan=${s2.json.scanId}`)
  assert.equal(running.status, 409)
  assert.equal(running.json.code, 'SCAN3D_NOT_READY')
  assert.deepEqual((await getModel(`/api/photo?op=3d-model&item=${item}`)).bytes, firstModel.bytes)

  // it finishes: the item's model is now the second one, and the first one's URL names its scan
  now += 6000
  const after = await status(`item=${item}`)
  assert.equal(after.json.scanId, s2.json.scanId)
  assert.equal(after.json.latest, undefined)
  assert.equal(after.json.modelPath, `/api/photo?op=3d-model&item=${item}&v=${after.json.sha256}`)
  const old = await status(`scan=${first.scanId}`)
  assert.equal(old.json.modelPath, `/api/photo?op=3d-model&scan=${first.scanId}&v=${first.sha256}`)

  // a scan that never finishes is given up after 20 minutes, and a new one may start; the old model stays
  const stuck: Scan3dProvider = { ...mock, status: async () => ({ status: 'running' }) }
  setScan3dProviderOverride(stuck)
  try {
    const s3 = await start(scanBody(item, owner))
    assert.equal(s3.status, 200)
    now += 10 * 60_000
    assert.equal((await start(scanBody(item, owner))).json.code, 'SCAN3D_IN_PROGRESS')
    now += 11 * 60_000
    const st = await status(`scan=${s3.json.scanId}`)
    assert.equal(st.json.status, 'error')
    assert.match(String(st.json.error), /took too long/)
    const shown = await status(`item=${item}`)
    assert.equal(shown.json.scanId, s2.json.scanId)
    assert.deepEqual(shown.json.latest, { scanId: s3.json.scanId, status: 'error' })
    assert.equal(shown.headers['cache-control'], 'public, max-age=30')
  } finally {
    setScan3dProviderOverride(mock)
  }
  assert.equal((await start(scanBody(item, owner))).status, 200)

  // an item whose only scan failed: status error, model refused
  const fail: Scan3dProvider = { ...mock, status: async () => ({ status: 'error', error: 'no confident points: take sharper photos' }) }
  setScan3dProviderOverride(fail)
  try {
    const n = newItem()
    await start(scanBody(n.item, n.owner))
    now += 2100
    const st = await status(`item=${n.item}`)
    assert.equal(st.json.status, 'error')
    assert.equal(st.json.error, 'no confident points: take sharper photos')
    assert.equal((await getModel(`/api/photo?op=3d-model&item=${n.item}`)).json.code, 'SCAN3D_FAILED')
  } finally {
    setScan3dProviderOverride(mock)
  }

  // no scan, unknown and malformed ids
  const none = newItem()
  const ns = await status(`item=${none.item}`)
  assert.equal(ns.status, 404)
  assert.equal(ns.json.code, 'NO_SCAN')
  assert.equal(ns.headers['cache-control'], 'public, max-age=30')
  const unknown = await status(`scan=${'f'.repeat(32)}`)
  assert.equal(unknown.status, 404)
  assert.equal(unknown.headers['cache-control'], 'no-store')
  assert.equal((await status('scan=../x')).json.code, 'BAD_SCAN')
  assert.equal((await status('item=nope')).json.code, 'BAD_ITEM')
  assert.equal((await call({ path: '/api/photo?op=3d-status' })).json.code, 'BAD_ITEM')
  assert.equal((await getModel(`/api/photo?op=3d-model&item=${none.item}`)).json.code, 'NO_SCAN')
})

// ---- selection and /api/health ----

test('selection: Modal when TAGIFI_3D_URL and TAGIFI_3D_SECRET are set, else the mock with the simulator, else off (503); health names variables only', async () => {
  setScan3dProviderOverride(null)
  try {
    const mode = async () => {
      const r = await callHandler(health, { url: '/api/health' })
      assert.deepEqual(leaks(r.text), [])
      const problems = (r.json.problems as string[]).filter((p) => /SCAN3D|TAGIFI_3D/.test(p)) // only this area's
      return { scan3d: (r.json.mode as Record<string, unknown>).scan3d, problems: problems.join(' | ') }
    }
    assert.deepEqual(await mode(), { scan3d: 'mock', problems: '' }) // local: the simulator is on
    await withEnv({ TAGIFI_3D_URL: BASE, TAGIFI_3D_SECRET: SECRET }, async () => assert.deepEqual(await mode(), { scan3d: 'modal', problems: '' }))
    await withEnv({ TAGIFI_3D_URL: `${BASE}/`, TAGIFI_3D_SECRET: SECRET, SCAN3D_PROVIDER: 'mock' }, async () => assert.equal((await mode()).scan3d, 'mock'))
    await withEnv({ SCAN3D_PROVIDER: 'off' }, async () => assert.equal((await mode()).scan3d, 'off'))
    await withEnv({ SCAN3D_PROVIDER: 'modal' }, async () => {
      const m = await mode()
      assert.equal(m.scan3d, 'off')
      assert.match(m.problems, /SCAN3D_PROVIDER=modal but TAGIFI_3D_URL/)
    })
    await withEnv({ TAGIFI_3D_URL: `http://${HOST}`, TAGIFI_3D_SECRET: SECRET }, async () => {
      const m = await mode()
      assert.equal(m.scan3d, 'mock') // not https: never used
      assert.match(m.problems, /not an https URL/)
    })
    await withEnv({ TAGIFI_3D_URL: BASE }, async () => assert.match((await mode()).problems, /TAGIFI_3D_SECRET missing/))
    await withEnv({ HALISI_ENABLE_SIM: '0' }, async () => {
      assert.equal((await mode()).scan3d, 'off')
      const { item, owner } = newItem()
      const r = await start(scanBody(item, owner))
      assert.equal(r.status, 503)
      assert.equal(r.json.code, 'SCAN3D_DISABLED')
    })
    await withEnv({ HALISI_ENABLE_SIM: '0', SCAN3D_PROVIDER: 'mock' }, async () => assert.match((await mode()).problems, /HALISI_ENABLE_SIM/))
    // a deployment without the simulator but with Modal set: modal
    await withEnv({ VERCEL: '1', TAGIFI_3D_URL: BASE, TAGIFI_3D_SECRET: SECRET }, async () => assert.equal((await mode()).scan3d, 'modal'))
  } finally {
    setScan3dProviderOverride(mock)
  }
})

// ---- the app's client ----

test('client: the app signs the same message, uses the same limits and URLs, and its typed calls reach the handler', async () => {
  const { item, owner } = newItem()
  const imgs = photos(4)
  const hashes = imgs.map((i) => hex(i.bytes))
  assert.equal(clientScan.scan3dMessage(item, hashes, 1700000000000), scan3dMessage(item, hashes, 1700000000000))
  assert.equal(clientScan.SCAN3D_MIN_IMAGES, scan3d.SCAN3D_MIN_IMAGES)
  assert.equal(clientScan.SCAN3D_MAX_IMAGES, scan3d.SCAN3D_MAX_IMAGES)
  assert.equal(clientScan.SCAN3D_IMAGE_MAX_BYTES, SCAN3D_IMAGE_MAX_BYTES)
  assert.equal(clientScan.SCAN3D_BODY_LIMIT, SCAN3D_BODY_LIMIT)
  // eight photos at the client's per-photo target fit in the body limit
  assert.ok(8 * Math.ceil(clientScan.SCAN3D_IMAGE_TARGET_BYTES / 3) * 4 + 8 * 32 + 1000 < SCAN3D_BODY_LIMIT)
  assert.equal(clientApi.model3dUrl(item), `/api/photo?op=3d-model&item=${item}`)
  assert.equal(clientApi.model3dUrl(item, 'abc'), `/api/photo?op=3d-model&item=${item}&v=abc`)

  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    assert.ok(String(url).startsWith('/api/photo?op=3d-'), String(url))
    const r = await call({ path: String(url), method: init.method ?? 'GET', raw: typeof init.body === 'string' ? init.body : undefined })
    return new Response(r.text || '{}', { status: r.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const realNow = Date.now
  Date.now = () => now // signScan3d stamps with Date.now; the server checks against the test clock
  try {
    const { PublicKey } = await import('@solana/web3.js')
    const signer = { publicKey: new PublicKey(owner.publicKey), signMessage: async (m: Uint8Array) => nacl.sign.detached(m, owner.secretKey) }
    const prepared = imgs.map((i) => ({ dataUrl: dataUrl(i), bytes: i.bytes.length, sha256Hex: hex(i.bytes), mime: i.mime }))
    assert.equal(await clientApi.find3dModel(item), null)
    const body = await clientScan.signScan3d(item, prepared, signer)
    const s = await clientApi.start3dScan(body)
    assert.match(s.scanId, /^[0-9a-f]{32}$/)
    now += 6000
    const st = await clientApi.get3dStatus({ scan: s.scanId })
    assert.equal(st.status, 'done')
    assert.equal((await clientApi.find3dModel(item))?.scanId, s.scanId)
    assert.equal((await clientApi.get3dStatus({ item, bust: s.scanId })).scanId, s.scanId)
    await assert.rejects(clientApi.start3dScan(body), (e: { code?: string }) => e.code === 'REPLAY')
    await assert.rejects(clientScan.signScan3d(item, prepared.slice(0, 1), signer), /2 to 8 photos/)
  } finally {
    globalThis.fetch = realFetch
    Date.now = realNow
  }
})
