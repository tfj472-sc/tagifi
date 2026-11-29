/**
 * The simulator's 3D scan service: no network, no cost. A job is queued for a moment, runs for about 5 s and then
 * "finishes" with a generated coloured point cloud (a vase or a box, a few thousand points), not the photographed
 * item. Stateless like the mock M-Pesa: the job id carries its start time, and the model is rebuilt from the id on
 * every fetch (deterministic, so its sha256 is the one the status reported), so it works across serverless instances.
 */
import { randomBytes } from 'node:crypto'
import { ApiError, sha256 } from '../../util.js'
import { pointCloudGlb } from './glb.js'
import type { Scan3dJobStatus, Scan3dProvider } from './provider.js'

export const MOCK_SCAN3D_RUNNING_MS = 1000
export const MOCK_SCAN3D_DONE_MS = 5000
export const MOCK_SCAN3D_POINTS = 6000

export interface MockScan3dOptions {
  /** Clock (tests). */
  now?: () => number
  runningAfterMs?: number
  doneAfterMs?: number
  points?: number
}

const JOB_ID = /^mock-([0-9a-z]{1,12})-([0-9a-f]{32})$/

/** A small seeded PRNG (mulberry32): the same job id always gives the same model. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp8 = (x: number) => Math.max(0, Math.min(255, Math.round(x)))

/** The generated model of a job: a vase or a box standing on a patch of floor, with a little scan noise. */
export function mockModel(jobId: string, points = MOCK_SCAN3D_POINTS): Buffer {
  const seed = sha256(Buffer.from(jobId, 'utf8')).readUInt32LE(0)
  const r = rng(seed)
  const vase = (seed & 1) === 0
  const pos = new Float32Array(points * 3)
  const col = new Uint8Array(points * 4)
  const floor = Math.floor(points * 0.15)
  const noise = () => (r() - 0.5) * 0.008
  const put = (i: number, x: number, y: number, z: number, c: [number, number, number]) => {
    pos[i * 3] = x + noise()
    pos[i * 3 + 1] = y + noise()
    pos[i * 3 + 2] = z + noise()
    col[i * 4] = clamp8(c[0])
    col[i * 4 + 1] = clamp8(c[1])
    col[i * 4 + 2] = clamp8(c[2])
    col[i * 4 + 3] = 255
  }
  const light = (nx: number, nz: number) => 0.7 + 0.3 * Math.max(-1, Math.min(1, nx * 0.6 + nz * 0.8))
  for (let i = 0; i < points; i++) {
    if (i < floor) {
      // the table or floor around the item, as a real scan keeps it
      const a = r() * Math.PI * 2
      const d = 0.25 + Math.sqrt(r()) * 0.45
      const g = 150 + r() * 30
      put(i, Math.cos(a) * d, -0.6, Math.sin(a) * d, [g, g - 4, g - 10])
      continue
    }
    if (vase) {
      const t = r()
      const radius = 0.12 + 0.2 * Math.pow(Math.sin(Math.PI * t), 0.8) + 0.05 * Math.cos(3 * Math.PI * t)
      const a = r() * Math.PI * 2
      const nx = Math.cos(a)
      const nz = Math.sin(a)
      const band = Math.sin(t * 40) > 0.85 ? 0.6 : 1
      const s = light(nx, nz) * band
      put(i, nx * radius, t * 1.2 - 0.6, nz * radius, [196 * s, 98 * s, 60 * s])
    } else {
      // a 0.5 x 0.8 x 0.3 box (a phone box), each face its own shade
      const w = 0.5
      const h = 0.8
      const dpt = 0.3
      const areas = [w * h, w * h, dpt * h, dpt * h, w * dpt, w * dpt]
      let pick = r() * areas.reduce((x, y) => x + y, 0)
      let f = 0
      while (pick > areas[f] && f < 5) pick -= areas[f++]
      const u = r() - 0.5
      const v = r() - 0.5
      const y0 = -0.6 + h / 2
      const faces: Array<[number, number, number, number, number]> = [
        [u * w, y0 + v * h, dpt / 2, 0, 1],
        [u * w, y0 + v * h, -dpt / 2, 0, -1],
        [w / 2, y0 + v * h, u * dpt, 1, 0],
        [-w / 2, y0 + v * h, u * dpt, -1, 0],
        [u * w, y0 + h / 2, v * dpt, 0, 0.3],
        [u * w, y0 - h / 2, v * dpt, 0, -0.3],
      ]
      const [x, y, z, nx, nz] = faces[f]
      const stripe = f < 2 && Math.abs(v) < 0.08 ? 1.35 : 1
      const s = light(nx, nz) * stripe
      put(i, x, y, z, [52 * s, 84 * s, 140 * s])
    }
  }
  return pointCloudGlb(pos, col, 'TagiFi mock 3D scan')
}

export function createMockScan3d(o: MockScan3dOptions = {}): Scan3dProvider {
  const now = o.now ?? (() => Date.now())
  const runningAfter = o.runningAfterMs ?? MOCK_SCAN3D_RUNNING_MS
  const doneAfter = o.doneAfterMs ?? MOCK_SCAN3D_DONE_MS
  const points = o.points ?? MOCK_SCAN3D_POINTS
  const startedAt = (jobId: string): number | null => {
    const m = JOB_ID.exec(jobId)
    if (!m) return null
    const t = parseInt(m[1], 36)
    return Number.isSafeInteger(t) ? t : null
  }
  const status = async (jobId: string): Promise<Scan3dJobStatus> => {
    const t0 = startedAt(jobId)
    if (t0 === null) return { status: 'error', error: 'The simulated 3D service does not know this job' }
    const age = now() - t0
    if (age < runningAfter) return { status: 'queued' }
    if (age < doneAfter) return { status: 'running' }
    const glb = mockModel(jobId, points)
    return { status: 'done', sha256: sha256(glb).toString('hex'), bytes: glb.length, points }
  }
  return {
    kind: 'mock',
    async start() {
      return { jobId: `mock-${now().toString(36)}-${randomBytes(16).toString('hex')}`, status: 'queued' }
    },
    status,
    async fetchModel(jobId, maxBytes) {
      if ((await status(jobId)).status !== 'done') throw new ApiError(409, 'SCAN3D_NOT_READY', 'The 3D model is not ready yet')
      const glb = mockModel(jobId, points)
      if (glb.length > maxBytes) throw new ApiError(502, 'MODEL_TOO_LARGE', 'The 3D model is too large to show')
      return glb
    },
  }
}

export const mockScan3d = createMockScan3d()
