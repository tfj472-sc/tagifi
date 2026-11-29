/**
 * VGGT on Modal (modal/vggt_service.py), reached only from the server:
 *   POST {TAGIFI_3D_URL}/jobs {images: [<raw base64>]}       Authorization: Bearer {TAGIFI_3D_SECRET} -> {jobId, status}
 *   GET  {TAGIFI_3D_URL}/jobs/{jobId}                         same header -> {status, sha256?, bytes?, points?, error?}
 *   GET  {TAGIFI_3D_URL}/models/{jobId}.glb                   no auth (the 128-bit job id is the capability)
 * TAGIFI_3D_URL contains the owner's Modal workspace name: no error, log line or response built here contains it
 * (fetch errors, whose messages can name the host, are replaced by fixed texts, and the job's own error text is
 * scrubbed of URLs). Redirects are refused, so the bearer token only ever goes to that URL.
 */
import { ApiError, cleanText } from '../../util.js'
import { scan3dModalConfig } from '../config.js'
import type { Scan3dJobStatus, Scan3dProvider } from './provider.js'

export interface ModalScan3dOptions {
  /** Injected fetch (tests); default: the global fetch at call time. */
  fetch?: typeof fetch
  /** Injected settings (tests); default: TAGIFI_3D_URL / TAGIFI_3D_SECRET. */
  config?: () => { base: string; secret: string } | null
  /**
   * Milliseconds. The serverless function has 30 s in all: a start may first poll the item's previous scan (status)
   * and a model request may poll the newest scan before downloading, so each pair stays under that.
   */
  timeouts?: { start?: number; status?: number; model?: number }
}

const JOB_ID = /^[0-9a-f]{32}$/
const SHA256 = /^[0-9a-f]{64}$/
const STATUSES = new Set(['queued', 'running', 'done', 'error'])

const unavailable = () => new ApiError(503, 'SCAN3D_UNAVAILABLE', 'The 3D scan service is not reachable right now. Try again in a minute.')
const invalid = () => new ApiError(502, 'SCAN3D_ERROR', 'The 3D scan service sent an invalid response')
const refusedCreds = () => new ApiError(502, 'SCAN3D_ERROR', 'The 3D scan service refused this server (check TAGIFI_3D_SECRET)')
const tooLarge = (max: number) => new ApiError(502, 'MODEL_TOO_LARGE', `The 3D model is too large to show (${Math.floor(max / (1024 * 1024))} MB at most)`)

/** A provider text without URLs, the configured host or the secret, as one short line. */
export function scrubProviderText(s: unknown, cfg: { base: string; secret: string } | null): string {
  if (typeof s !== 'string') return ''
  let t = s
  if (cfg) {
    let host = ''
    try {
      host = new URL(cfg.base).host
    } catch {
      /* the config is validated already */
    }
    // Modal hosts are <workspace>--<app>-<function>.modal.run: the workspace name alone is scrubbed too
    const workspace = host.includes('--') ? host.split('--')[0] : ''
    for (const secret of [cfg.base, host, cfg.secret, workspace].filter((x) => x.length >= 4)) t = t.split(secret).join('')
  }
  t = t.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '').replace(/\S*modal\.run\S*/gi, '')
  return cleanText(t).slice(0, 200)
}

export function createModalScan3d(o: ModalScan3dOptions = {}): Scan3dProvider {
  const getConfig = o.config ?? scan3dModalConfig
  const t = { start: o.timeouts?.start ?? 18_000, status: o.timeouts?.status ?? 8_000, model: o.timeouts?.model ?? 20_000 }

  const cfg = () => {
    const c = getConfig()
    if (!c) throw new ApiError(503, 'SCAN3D_DISABLED', '3D scans with Modal are not configured on this server (TAGIFI_3D_URL / TAGIFI_3D_SECRET)')
    return c
  }

  async function send(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const f = o.fetch ?? globalThis.fetch
    try {
      return await f(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    } catch {
      throw unavailable() // network error, timeout or redirect; its message may name the host, so it is dropped
    }
  }

  async function json(r: Response): Promise<Record<string, unknown>> {
    let j: unknown
    try {
      j = await r.json()
    } catch {
      throw r.ok ? invalid() : statusError(r.status)
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw invalid()
    return j as Record<string, unknown>
  }

  function statusError(status: number): ApiError {
    if (status === 401 || status === 403) return refusedCreds()
    if (status === 429 || status >= 500) return unavailable()
    return new ApiError(502, 'SCAN3D_ERROR', `The 3D scan service refused the request (HTTP ${status})`)
  }

  const jobUrl = (base: string, jobId: string, suffix = '') => {
    if (!JOB_ID.test(jobId)) throw invalid()
    return `${base}/${suffix ? 'models' : 'jobs'}/${jobId}${suffix}`
  }

  return {
    kind: 'modal',
    async start(images) {
      const c = cfg()
      const r = await send(
        `${c.base}/jobs`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${c.secret}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ images: images.map((i) => i.b64) }),
        },
        t.start,
      )
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined)
        if (r.status === 400 || r.status === 413 || r.status === 415 || r.status === 422)
          throw new ApiError(502, 'SCAN3D_ERROR', 'The 3D scan service refused these photos. Take new JPEG photos and try again.')
        throw statusError(r.status)
      }
      const j = await json(r)
      if (typeof j.jobId !== 'string' || !JOB_ID.test(j.jobId)) throw invalid()
      const status = typeof j.status === 'string' && STATUSES.has(j.status) ? (j.status as Scan3dJobStatus['status']) : 'queued'
      return { jobId: j.jobId, status: status === 'done' || status === 'error' ? 'queued' : status }
    },

    async status(jobId) {
      const c = cfg()
      const r = await send(jobUrl(c.base, jobId), { headers: { Authorization: `Bearer ${c.secret}` } }, t.status)
      if (r.status === 404) {
        await r.body?.cancel().catch(() => undefined)
        return { status: 'error', error: 'The 3D scan service no longer has this job' }
      }
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined)
        throw statusError(r.status)
      }
      const j = await json(r)
      if (typeof j.status !== 'string' || !STATUSES.has(j.status)) throw invalid()
      if (j.status === 'error') return { status: 'error', error: scrubProviderText(j.error, c) || 'The 3D reconstruction failed' }
      if (j.status !== 'done') return { status: j.status as 'queued' | 'running' }
      const ok = typeof j.sha256 === 'string' && SHA256.test(j.sha256) && Number.isSafeInteger(j.bytes) && (j.bytes as number) > 0
      if (!ok) return { status: 'error', error: 'The 3D scan service returned an invalid result' }
      const points = Number.isSafeInteger(j.points) && (j.points as number) >= 0 ? (j.points as number) : undefined
      return { status: 'done', sha256: j.sha256 as string, bytes: j.bytes as number, points }
    },

    async fetchModel(jobId, maxBytes) {
      const c = cfg()
      const r = await send(jobUrl(c.base, jobId, '.glb'), {}, t.model)
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined)
        if (r.status === 404) throw new ApiError(502, 'SCAN3D_ERROR', 'The 3D scan service has no model for this scan')
        throw statusError(r.status)
      }
      const declared = Number(r.headers.get('content-length') ?? NaN)
      if (Number.isFinite(declared) && declared > maxBytes) {
        await r.body?.cancel().catch(() => undefined)
        throw tooLarge(maxBytes)
      }
      if (!r.body) throw invalid()
      const reader = r.body.getReader()
      const chunks: Buffer[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > maxBytes) {
            await reader.cancel().catch(() => undefined)
            throw tooLarge(maxBytes)
          }
          chunks.push(Buffer.from(value))
        }
      } catch (err) {
        if (err instanceof ApiError) throw err
        throw unavailable() // the download broke off (timeout, reset)
      }
      return Buffer.concat(chunks, size)
    },
  }
}

export const modalScan3d = createModalScan3d()
