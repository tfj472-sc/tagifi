import type { ApiErrorBody, Ok, PhotoUploadResponse, Scan3dStartResponse, Scan3dStatusResponse } from '../shared/api-contract.js'
import { clientIp, queryParam, rateLimit, readJson, route, runOp, sendJson, type OpDef, type Req } from './_lib/http.js'
import { scan3dProvider } from './_lib/integrations/registry.js'
import { loadPhoto, PHOTO_BODY_LIMIT, savePhoto } from './_lib/photo.js'
import { fetch3dModel, get3dStatus, model3dScan, SCAN3D_BODY_LIMIT, start3dScan } from './_lib/scan3d.js'
import { ApiError } from './_lib/util.js'

/**
 * "No photo" is cached too, for a shorter time: most shop items have no photo, and an uncacheable 404 would send every
 * shop view's photo requests to the function and the store. The uploader's own browser asks with ?v=<sha256> right
 * after an upload, so it never sees the cached 404; other viewers see a new photo within this many seconds.
 */
export const NO_PHOTO_MAX_AGE = 30
/** A finished 3D scan's status (and "no scan"), like "no photo": briefly cacheable. */
export const SCAN3D_STATUS_MAX_AGE = 30
/** A model URL whose ?v= is the model's sha256 never changes: a day. Without ?v=: 5 minutes; an outdated ?v=: 1 minute. */
export const MODEL_MAX_AGE = { pinned: 86400, unversioned: 300, outdated: 60 } as const

const ifNoneMatch = (req: Req): string => {
  const v = req.headers['if-none-match']
  return (Array.isArray(v) ? v.join(',') : v) ?? ''
}
const etagMatches = (req: Req, etag: string): boolean => {
  const tags = ifNoneMatch(req).split(',').map((t) => t.trim().replace(/^W\//, ''))
  return tags.includes(etag) || tags.includes('*')
}
const cacheFor = (sec: number) => ({ 'Cache-Control': `public, max-age=${sec}`, 'Vercel-CDN-Cache-Control': `max-age=${sec}` })
const scanQuery = (req: Req) => ({ item: queryParam(req, 'item'), scan: queryParam(req, 'scan') })

/**
 * 3D scans (app/api/_lib/scan3d.ts), on this function so the deployment stays within Vercel's function budget:
 * POST ?op=3d-start (signed, 4 MB body), GET ?op=3d-status&item=|scan=, GET ?op=3d-model&item=|scan=[&v=<sha256>].
 */
const SCAN3D_OPS: Record<string, OpDef> = {
  '3d-start': {
    methods: ['POST'],
    // every attempt; scans actually started are limited more tightly per IP, item and server in start3dScan
    limit: { bucket: 'scan3d-try', max: 30, windowSec: 3600, network: true },
    async run(req) {
      scan3dProvider() // 503 SCAN3D_DISABLED before a 4 MB body is read
      const b = await readJson(req, SCAN3D_BODY_LIMIT)
      return { ok: true, ...(await start3dScan(b, clientIp(req))) } satisfies Ok<Scan3dStartResponse>
    },
  },
  '3d-status': {
    methods: ['GET'],
    limit: { bucket: 'scan3d-status', max: 600, windowSec: 600 },
    async run(req, res) {
      const q = scanQuery(req)
      try {
        const { status, cacheable } = await get3dStatus(q)
        sendJson(res, 200, { ok: true, ...status } satisfies Ok<Scan3dStatusResponse>, cacheable ? cacheFor(SCAN3D_STATUS_MAX_AGE) : {})
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'NO_SCAN' || q.scan !== undefined) throw err
        sendJson(res, 404, { ok: false, code: err.code, error: err.message } satisfies ApiErrorBody, cacheFor(SCAN3D_STATUS_MAX_AGE))
      }
    },
  },
  '3d-model': {
    methods: ['GET'],
    // a CDN hit never reaches the function; a miss fetches up to 4 MB from the scan service
    limit: { bucket: 'scan3d-model', max: 60, windowSec: 600 },
    async run(req, res) {
      const rec = await model3dScan(scanQuery(req))
      const v = queryParam(req, 'v')
      const maxAge = v === undefined ? MODEL_MAX_AGE.unversioned : v === rec.sha256 ? MODEL_MAX_AGE.pinned : MODEL_MAX_AGE.outdated
      const etag = `"${rec.sha256}"`
      // set only once the model is in hand: an error body must not get these cache headers
      const headers = { ...cacheFor(maxAge), ETag: etag, 'X-Content-Type-Options': 'nosniff' }
      if (etagMatches(req, etag)) {
        for (const [k, val] of Object.entries(headers)) res.setHeader(k, val)
        res.statusCode = 304
        res.end()
        return
      }
      const bytes = await fetch3dModel(rec)
      for (const [k, val] of Object.entries(headers)) res.setHeader(k, val)
      res.statusCode = 200
      res.setHeader('Content-Type', 'model/gltf-binary')
      res.setHeader('Content-Length', String(bytes.length))
      res.end(bytes)
    },
  },
}

/**
 * GET /api/photo?item=<item>: the item's photo bytes, public and cacheable for a minute. Same-origin <img> loads send
 * no Origin header, so route()'s origin check lets them through; a cross-site fetch with an Origin is still refused.
 * POST /api/photo: {item, image, ts, signer, signature}, see _lib/photo.ts. Only POST is rate-limited (a shop page
 * loads many photos at once, and users behind one carrier NAT share an IP; a per-IP counter would also cost one store
 * command per GET, as much as the read it guards). Both the photo and "no photo" are CDN-cacheable instead.
 * With ?op=: the 3D scan operations above.
 */
export default route(['GET', 'POST'], async (req, res) => {
  if (queryParam(req, 'op') !== undefined) return runOp('photo', SCAN3D_OPS, req, res)

  if (req.method === 'POST') {
    await rateLimit(req, 'photo', 10, 600)
    const b = await readJson(req, PHOTO_BODY_LIMIT)
    return { ok: true, ...(await savePhoto(b)) } satisfies Ok<PhotoUploadResponse>
  }

  const p = await loadPhoto(queryParam(req, 'item'))
  if (!p)
    return sendJson(res, 404, { ok: false, code: 'NO_PHOTO', error: 'This item has no photo' } satisfies ApiErrorBody, {
      'Cache-Control': `public, max-age=${NO_PHOTO_MAX_AGE}`,
      'Vercel-CDN-Cache-Control': `max-age=${NO_PHOTO_MAX_AGE}`,
    })
  const etag = `"${p.sha256}"`
  res.setHeader('Cache-Control', 'public, max-age=60')
  // Vercel's CDN caches function responses only when told to; this keeps the store read to one per minute per URL.
  res.setHeader('Vercel-CDN-Cache-Control', 'max-age=60')
  res.setHeader('ETag', etag)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (etagMatches(req, etag)) {
    res.statusCode = 304
    res.end()
    return
  }
  res.statusCode = 200
  res.setHeader('Content-Type', p.mime)
  res.setHeader('Content-Length', String(p.bytes.length))
  res.end(p.bytes)
})
