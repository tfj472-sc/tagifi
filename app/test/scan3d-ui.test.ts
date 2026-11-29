// The 3D scan screens' pure helpers (app/src/lib/scan3d.ts, app/src/lib/pointCloud.ts): photo budgets that keep the
// signed request inside the API's body limit, polling back-off, the per-browser memory of running scans, error text,
// and the viewer's framing of point clouds with stray points.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fitDistance, pointSize, robustFrame } from '../src/lib/pointCloud'

// a localStorage for the pending-scan memory (the module reads it through lib/store.ts, which never throws)
const mem = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
})

interface Prepared {
  dataUrl: string
  bytes: number
  sha256Hex: string
  mime: 'image/jpeg' | 'image/webp'
}
// lib/scan3d.ts imports DOM-typed modules (lib/photo.ts), which the API tsconfig (node types only) does not load
const clientScanModule: string = '../src/lib/scan3d.ts'
const clientErrorsModule: string = '../src/lib/errors.ts'
const scan = (await import(clientScanModule)) as {
  SCAN3D_BODY_LIMIT: number
  SCAN3D_IMAGE_MAX_BYTES: number
  SCAN3D_CAPTURE_MAX_BYTES: number
  SCAN3D_MAX_IMAGES: number
  SCAN3D_ANGLES: ReadonlyArray<{ id: string; label: string }>
  SCAN3D_RECOMMENDED_IMAGES: { min: number; max: number }
  scanImageBudget(n: number): number
  dataUrlChars(bytes: number): number
  fitScanImages(shots: Array<{ file: unknown; photo: Prepared }>, prepare: (file: unknown, maxBytes: number) => Promise<Prepared>): Promise<Prepared[]>
  pollDelay(polls: number, failures: number, hidden?: boolean): number
  fmtElapsed(ms: number): string
  shortFingerprint(sha: string): string
  scan3dErrorText(e: unknown): string
  pendingScan(item: string, now?: number): { scanId: string; at: number } | null
  rememberPendingScan(item: string, scanId: string, at?: number): void
  forgetPendingScan(item: string, scanId?: string): void
}
const { ApiError } = (await import(clientErrorsModule)) as { ApiError: new (code: string, message: string) => Error & { code: string } }

const photo = (bytes: number, tag: string): Prepared => ({ dataUrl: `data:image/jpeg;base64,${'A'.repeat(Math.ceil(bytes / 3) * 4)}`, bytes, sha256Hex: tag, mime: 'image/jpeg' })

test('3D photos: up to 6 keep 500 KB each; 7 or 8 get a smaller budget so the signed body fits 4 MB', () => {
  for (let n = 2; n <= 6; n++) assert.equal(scan.scanImageBudget(n), scan.SCAN3D_CAPTURE_MAX_BYTES, `n=${n}`)
  assert.ok(scan.scanImageBudget(7) < scan.SCAN3D_CAPTURE_MAX_BYTES)
  assert.ok(scan.scanImageBudget(8) < scan.scanImageBudget(7))
  for (let n = 2; n <= scan.SCAN3D_MAX_IMAGES; n++) {
    const b = scan.scanImageBudget(n)
    assert.ok(b <= scan.SCAN3D_IMAGE_MAX_BYTES, `n=${n}: within the API's per-photo limit`)
    // n data URLs at the budget, plus a generous JSON envelope (item, signer, signature, ts, keys)
    assert.ok(n * scan.dataUrlChars(b) + 600 <= scan.SCAN3D_BODY_LIMIT, `n=${n}: body fits`)
  }
  // a real body at the 8-photo budget
  const imgs = Array.from({ length: 8 }, (_, i) => photo(scan.scanImageBudget(8), String(i)).dataUrl)
  const body = JSON.stringify({ item: '1'.repeat(44), images: imgs, ts: Date.now(), signer: '1'.repeat(44), signature: 'A'.repeat(88) })
  assert.ok(body.length <= scan.SCAN3D_BODY_LIMIT, `${body.length}`)
  // the guided capture asks for 6 angles, within the recommended range
  assert.equal(scan.SCAN3D_ANGLES.length, 6)
  assert.ok(scan.SCAN3D_ANGLES.length >= scan.SCAN3D_RECOMMENDED_IMAGES.min && scan.SCAN3D_ANGLES.length <= scan.SCAN3D_MAX_IMAGES)
})

test('3D photos: only photos over the budget are re-encoded, from their original file, in order', async () => {
  const big = scan.SCAN3D_CAPTURE_MAX_BYTES
  const shots = Array.from({ length: 8 }, (_, i) => ({ file: `file-${i}`, photo: photo(i % 2 ? 100_000 : big, `p${i}`) }))
  const asked: Array<[unknown, number]> = []
  const out = await scan.fitScanImages(shots, async (file, maxBytes) => {
    asked.push([file, maxBytes])
    return photo(maxBytes - 10, `re-${String(file)}`)
  })
  assert.deepEqual(asked.map((a) => a[0]), ['file-0', 'file-2', 'file-4', 'file-6'])
  assert.ok(asked.every((a) => a[1] === scan.scanImageBudget(8)))
  assert.deepEqual(out.map((p) => p.sha256Hex), ['re-file-0', 'p1', 're-file-2', 'p3', 're-file-4', 'p5', 're-file-6', 'p7'])
  // 6 photos at 500 KB already fit: nothing re-encoded
  const six = await scan.fitScanImages(shots.slice(0, 6).map((s) => ({ ...s, photo: photo(big, s.photo.sha256Hex) })), async () => {
    throw new Error('should not re-encode')
  })
  assert.equal(six.length, 6)
})

test('3D progress: polls every 3 s slowing to 5 s, back off after failures, slow while hidden', () => {
  assert.equal(scan.pollDelay(0, 0), 3000)
  assert.ok(scan.pollDelay(4, 0) > 3000 && scan.pollDelay(4, 0) <= 5000)
  assert.equal(scan.pollDelay(100, 0), 5000)
  assert.deepEqual([1, 2, 3, 4, 9].map((f) => scan.pollDelay(3, f)), [5000, 10000, 20000, 30000, 30000])
  assert.equal(scan.pollDelay(0, 0, true), 15000)
  assert.equal(scan.fmtElapsed(0), '0:00')
  assert.equal(scan.fmtElapsed(65_400), '1:05')
  assert.equal(scan.fmtElapsed(-5000), '0:00')
  const sha = 'ab'.repeat(32)
  assert.equal(scan.shortFingerprint(sha), `${sha.slice(0, 8)}…${sha.slice(-4)}`)
})

test('3D progress: a scan started in this browser is remembered for a reload, then forgotten', () => {
  const id = 'c'.repeat(32)
  const t0 = 1_700_000_000_000
  assert.equal(scan.pendingScan('ITEM', t0), null)
  scan.rememberPendingScan('ITEM', id, t0)
  assert.deepEqual(scan.pendingScan('ITEM', t0 + 60_000), { scanId: id, at: t0 })
  assert.equal(scan.pendingScan('ITEM', t0 + 31 * 60_000), null, 'too old to resume')
  scan.forgetPendingScan('ITEM', 'd'.repeat(32)) // another scan id: kept
  assert.ok(scan.pendingScan('ITEM', t0 + 1000))
  scan.forgetPendingScan('ITEM', id)
  assert.equal(scan.pendingScan('ITEM', t0 + 1000), null)
  // junk in storage is ignored
  localStorage.setItem('tagifi:scan3d-pending', '{"ITEM":{"scanId":"not-hex","at":1}}')
  assert.equal(scan.pendingScan('ITEM', 2), null)
  localStorage.setItem('tagifi:scan3d-pending', 'nope')
  assert.equal(scan.pendingScan('ITEM'), null)
})

test('3D errors: a reused signature asks to sign again (not the tap text); the API limits keep their own words', () => {
  assert.match(scan.scan3dErrorText(new ApiError('REPLAY', 'x')), /sign once more/)
  assert.equal(scan.scan3dErrorText(new ApiError('RATE_LIMITED', 'This item reached its limit of 3 3D scans this hour.')), 'This item reached its limit of 3 3D scans this hour.')
  assert.match(scan.scan3dErrorText(new ApiError('SCAN3D_DISABLED', 'x')), /not available/)
  assert.equal(scan.scan3dErrorText(new ApiError('SCAN3D_IN_PROGRESS', 'A 3D scan of this item is still running.')), 'A 3D scan of this item is still running.')
  assert.match(scan.scan3dErrorText(new Error('User rejected the request')), /declined/)
})

test('3D viewer: framing ignores stray points far from the item', () => {
  const pts: Array<[number, number, number]> = []
  for (let i = 0; i < 2000; i++) {
    const t = (i / 2000) * Math.PI * 2
    const z = ((i * 7919) % 2000) / 1000 - 1
    const r = Math.sqrt(1 - z * z)
    pts.push([5 + r * Math.cos(t), -2 + z, 1 + r * Math.sin(t)])
  }
  for (let i = 0; i < 40; i++) pts.push([500 + i, 500, -500]) // background junk
  pts.push([NaN, 0, 0])
  const f = robustFrame(pts.length, (i, out) => {
    out[0] = pts[i][0]
    out[1] = pts[i][1]
    out[2] = pts[i][2]
  })
  assert.ok(f)
  assert.ok(Math.abs(f.center[0] - 5) < 0.2 && Math.abs(f.center[1] + 2) < 0.2 && Math.abs(f.center[2] - 1) < 0.2, `${f.center}`)
  assert.ok(f.radius > 0.8 && f.radius < 1.3, `${f.radius}`)
  assert.equal(robustFrame(0, () => {}), null)
  // sizes: a sparse cloud gets bigger points than a dense one, both within 0.6 % .. 4 % of the radius (before the fov scale)
  const tan = Math.tan((20 * Math.PI) / 180)
  const sparse = pointSize(1, 6000, 40) * tan
  const dense = pointSize(1, 200_000, 40) * tan
  assert.ok(sparse > dense)
  assert.ok(sparse <= 0.04 + 1e-9 && dense >= 0.006 - 1e-9)
  // the camera is far enough to see the whole sphere, also in a tall view
  assert.ok(fitDistance(1, 40, 4 / 3) > 1 / Math.sin((20 * Math.PI) / 180) - 1e-9)
  assert.ok(fitDistance(1, 40, 0.5) > fitDistance(1, 40, 4 / 3))
})

test('3D viewer: the corners of a flat or long item stay in view at every turn', () => {
  // evenly spread points on flat items (a square tile, a 3:2 picture frame, a 4:1 box, a 10:1 strap): the camera
  // at fitDistance sees a sphere of fitDistance * sin(half fov); every point, corners included, must be inside it
  const plate = (nx: number, ny: number, w: number, h: number) => {
    const pts: Array<[number, number, number]> = []
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) pts.push([((i + 0.5) / nx - 0.5) * w, 0.3, ((j + 0.5) / ny - 0.5) * h])
    return pts
  }
  const fov = 40
  for (const [name, pts] of [
    ['square', plate(200, 200, 2, 2)],
    ['3:2', plate(300, 200, 3, 2)],
    ['4:1', plate(400, 100, 4, 1)],
    ['10:1', plate(500, 50, 10, 1)],
  ] as const) {
    const f = robustFrame(pts.length, (i, out) => {
      out[0] = pts[i][0]
      out[1] = pts[i][1]
      out[2] = pts[i][2]
    })
    assert.ok(f, name)
    const seen = fitDistance(f.radius, fov, 1) * Math.sin(((fov / 2) * Math.PI) / 180)
    const far = Math.max(...pts.map((p) => Math.hypot(p[0] - f.center[0], p[1] - f.center[1], p[2] - f.center[2])))
    assert.ok(far <= seen, `${name}: farthest point ${far.toFixed(3)} outside the view sphere ${seen.toFixed(3)}`)
  }
})
