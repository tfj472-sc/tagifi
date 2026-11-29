import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ApiErrorBody } from '../../shared/api-contract.js'
import { appUrl } from './config.js'
import { getStore } from './store.js'
import { ApiError } from './util.js'

export type Req = IncomingMessage & { body?: unknown; query?: Record<string, string | string[] | undefined> }
export type Res = ServerResponse
export type Handler = (req: Req, res: Res) => Promise<void> | void

/** JSON response, not cacheable unless `headers` says otherwise (they are set last, so they override the defaults). */
export function sendJson(res: Res, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
  res.end(JSON.stringify(body))
}

export const header = (req: Req, name: string): string | undefined => {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

/** Largest accepted request body. Every endpoint's real payload is well under 4 KB. */
export const MAX_BODY_BYTES = 64 * 1024
/** Deepest accepted JSON nesting. The deepest real payload, Daraja's STK callback, is 6 levels. */
export const MAX_JSON_DEPTH = 32
const tooLarge = () => new ApiError(413, 'TOO_LARGE', 'Body too large')
const badJson = (msg = 'Body must be JSON') => new ApiError(400, 'BAD_JSON', msg)

/**
 * Walk a parsed JSON value iteratively (no recursion, so no stack overflow): refuse nesting deeper than
 * MAX_JSON_DEPTH and, when `sizeLimit` is finite, stop as soon as the value's serialized size passes it.
 * Linear in the size of the value and exits early, unlike measuring with JSON.stringify.
 */
function checkParsed(root: unknown, sizeLimit: number): void {
  let size = 0
  const add = (n: number) => {
    size += n
    if (size > sizeLimit) throw tooLarge()
  }
  const stack: Array<[unknown, number]> = [[root, 0]]
  while (stack.length) {
    const [v, depth] = stack.pop()!
    if (v === null || typeof v !== 'object') {
      add(typeof v === 'string' ? v.length + 2 : String(v).length)
      continue
    }
    if (depth >= MAX_JSON_DEPTH) throw badJson('Body is nested too deeply')
    add(2)
    if (Array.isArray(v)) {
      for (const x of v) {
        add(1)
        stack.push([x, depth + 1])
      }
    } else {
      for (const k of Object.keys(v)) {
        add(k.length + 4)
        stack.push([(v as Record<string, unknown>)[k], depth + 1])
      }
    }
  }
}

/**
 * POST bodies must be JSON with Content-Type application/json. A cross-site page can only send a JSON content type
 * after a CORS preflight, which this API never approves, so foreign sites cannot drive the endpoints from a visitor's
 * browser.
 *
 * Bodies over `maxBytes` (default MAX_BODY_BYTES; an endpoint with a larger payload, such as a photo upload, passes
 * its own limit) are refused on every path. The local dev server streams the raw body (counted as it arrives). On Vercel `req.body` is parsed by the platform, up to its own 4.5 MB limit: a declared Content-Length is
 * checked before anything is parsed, and HTTP framing then bounds the body; without one (chunked upload) the parsed
 * value is measured by checkParsed, which also caps nesting depth on every path.
 */
export async function readJson(req: Req, maxBytes: number = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(header(req, 'content-type') ?? ''))
    throw new ApiError(415, 'BAD_CONTENT_TYPE', 'Content-Type must be application/json')
  const cl = header(req, 'content-length')?.trim()
  const declared = cl && /^\d+$/.test(cl) ? Number(cl) : undefined
  if (declared !== undefined && declared > maxBytes) throw tooLarge()
  let bounded = declared !== undefined // the body's byte size is already known to be within the limit
  let b: unknown
  try {
    b = req.body // Vercel parses lazily and throws on malformed JSON
  } catch {
    throw badJson()
  }
  if (b === undefined) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of req) {
      size += (c as Buffer).length
      if (size > maxBytes) throw tooLarge()
      chunks.push(c as Buffer)
    }
    b = Buffer.concat(chunks).toString('utf8')
    bounded = true
  }
  if (Buffer.isBuffer(b)) b = b.toString('utf8')
  if (typeof b === 'string') {
    if (Buffer.byteLength(b) > maxBytes) throw tooLarge()
    bounded = true
    if (!b.trim()) return {}
    try {
      b = JSON.parse(b)
    } catch {
      throw badJson()
    }
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw badJson('Body must be a JSON object')
  checkParsed(b, bounded ? Infinity : maxBytes)
  return b as Record<string, unknown>
}

/**
 * The raw request bytes, for webhooks whose signature covers the exact body (Uber, WhatsApp, the mock courier). Never
 * touches the content type. Reads the stream when it is still unread (local dev server, tests, and Vercel as long as
 * it has not buffered the body). When the platform already consumed the stream, falls back to `req.rawBody` and then
 * to `req.body`; a body the platform parsed into an object is re-serialised, which can differ from the bytes the
 * provider signed (its signature check then fails closed). See docs: check a webhook on a preview deployment.
 */
export async function readRaw(req: Req, maxBytes: number = MAX_BODY_BYTES): Promise<Buffer> {
  const cl = header(req, 'content-length')?.trim()
  if (cl && /^\d+$/.test(cl) && Number(cl) > maxBytes) throw tooLarge()
  const raw = (req as { rawBody?: unknown }).rawBody
  if (Buffer.isBuffer(raw)) {
    if (raw.length > maxBytes) throw tooLarge()
    return raw
  }
  const chunks: Buffer[] = []
  let size = 0
  if (!req.readableEnded) {
    for await (const c of req) {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c as string)
      size += b.length
      if (size > maxBytes) throw tooLarge()
      chunks.push(b)
    }
  }
  if (size > 0 || !('body' in req)) return Buffer.concat(chunks)
  let b: unknown
  try {
    b = req.body
  } catch {
    throw badJson()
  }
  const out = Buffer.isBuffer(b) ? b : typeof b === 'string' ? Buffer.from(b, 'utf8') : b && typeof b === 'object' ? Buffer.from(JSON.stringify(b)) : Buffer.alloc(0)
  if (out.length > maxBytes) throw tooLarge()
  return out
}

/** Browsers send Origin on cross-origin requests and on POSTs: it must be this app (same host, or HALISI_APP_URL). */
export function checkOrigin(req: Req): void {
  const origin = header(req, 'origin')
  if (!origin) return // not a browser (Daraja, curl, the e2e test)
  let host: string
  try {
    host = new URL(origin).host
  } catch {
    throw new ApiError(403, 'BAD_ORIGIN', 'Cross-site requests are not allowed')
  }
  const own = [header(req, 'x-forwarded-host'), header(req, 'host')].filter(Boolean)
  if (own.includes(host) || origin === new URL(appUrl()).origin) return
  throw new ApiError(403, 'BAD_ORIGIN', 'Cross-site requests are not allowed')
}

/** Client IP: Vercel sets x-real-ip / x-forwarded-for at its edge; locally the socket address. */
export const clientIp = (req: Req): string =>
  header(req, 'x-real-ip') ?? header(req, 'x-forwarded-for')?.split(',')[0]?.trim() ?? req.socket?.remoteAddress ?? 'unknown'

const HEXTET = /^[0-9a-f]{1,4}$/

/**
 * The network a client address counts as in a per-network limit: an IPv4 address as it is, an IPv6 address by its
 * /64 (one subscriber or LAN gets a whole /64, so a per-address limit could be dodged by rotating addresses in it).
 * An IPv4-mapped IPv6 address counts as its IPv4 address. Anything it cannot read is returned unchanged.
 */
export function ipNetwork(ip: string): string {
  let a = ip.trim().toLowerCase()
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1)
  const zone = a.indexOf('%')
  if (zone >= 0) a = a.slice(0, zone)
  if (!a.includes(':')) return a
  const mapped = /^(?:::|(?:0{1,4}:){5})ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a)
  if (mapped) return mapped[1]
  const halves = a.split('::')
  if (halves.length > 2) return a
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = 8 - head.length - tail.length
  if (halves.length === 2 ? fill < 1 : fill !== 0) return a
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail]
  if (!groups.every((g) => HEXTET.test(g))) return a
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`
}

/**
 * Fixed-window per-IP limit, shared across instances through the store. `network`: count an IPv6 client by its /64
 * (ipNetwork), for limits that guard real spend.
 */
export async function rateLimit(req: Req, bucket: string, limit: number, windowSec: number, network = false): Promise<void> {
  const ip = clientIp(req)
  const n = await getStore().incr(`rl:${bucket}:${network ? ipNetwork(ip) : ip}`, windowSec)
  if (n > limit) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.')
}

export const queryParam = (req: Req, name: string): string | undefined => {
  const v = req.query?.[name] ?? new URL(req.url ?? '/', 'http://x').searchParams.get(name) ?? undefined
  return Array.isArray(v) ? v[0] : v
}

/** Longest accepted string field (chip URLs are ~120 chars, keys 44, attestations ~250 in base64). */
export const MAX_FIELD_CHARS = 2048

/** A non-empty string field, or undefined. Over-long strings are refused before any parsing or decoding. */
export const str = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || !v) return undefined
  if (v.length > MAX_FIELD_CHARS) throw new ApiError(400, 'FIELD_TOO_LONG', 'A request field is too long')
  return v
}

export interface RouteOpts {
  /** Per-IP limit: requests per window. */
  limit?: { bucket: string; max: number; windowSec: number }
}

/** Wrap a handler: method check, origin check, optional rate limit, uniform error JSON. */
export function route(methods: string[], fn: (req: Req, res: Res) => Promise<unknown>, opts: RouteOpts = {}): Handler {
  return async (req, res) => {
    try {
      if (!methods.includes(req.method ?? 'GET')) {
        res.setHeader('Allow', methods.join(', '))
        throw new ApiError(405, 'METHOD', `Use ${methods.join(' or ')}`)
      }
      checkOrigin(req)
      if (opts.limit) await rateLimit(req, opts.limit.bucket, opts.limit.max, opts.limit.windowSec)
      const out = await fn(req, res)
      if (out !== undefined && !res.writableEnded) sendJson(res, 200, out)
    } catch (err) {
      if (err instanceof ApiError) return sendJson(res, err.status, { ok: false, code: err.code, error: err.message } satisfies ApiErrorBody)
      console.error(err)
      sendJson(res, 500, { ok: false, code: 'INTERNAL', error: 'Internal error' } satisfies ApiErrorBody)
    }
  }
}

/** One operation of an op-dispatched endpoint (`/api/<area>?op=<name>`). */
export interface OpDef {
  methods: Array<'GET' | 'POST'>
  run: (req: Req, res: Res) => Promise<unknown>
  /** Per-IP limit for this operation (on top of the endpoint's own, if any); `network`: per IPv6 /64 (ipNetwork). */
  limit?: { bucket: string; max: number; windowSec: number; network?: boolean }
}

/**
 * One serverless function per area (Vercel Hobby allows 12 per deployment): `?op=` picks the operation. Same guard
 * as route() (method, origin, uniform error JSON); then the op's own method list and rate limit.
 */
export function opRoute(area: string, ops: Record<string, OpDef>): Handler {
  const methods = [...new Set(Object.values(ops).flatMap((o) => o.methods))]
  return route(methods, (req, res) => runOp(area, ops, req, res))
}

/**
 * The `?op=` dispatch of opRoute, for a handler already inside route() (e.g. /api/photo, whose op-less GET and POST
 * keep serving photos): picks the op, checks its method, applies its rate limit and runs it.
 */
export async function runOp(area: string, ops: Record<string, OpDef>, req: Req, res: Res): Promise<unknown> {
  const name = queryParam(req, 'op') ?? ''
  const op = Object.prototype.hasOwnProperty.call(ops, name) ? ops[name] : undefined
  if (!op) throw new ApiError(404, 'UNKNOWN_OP', `Unknown ${area} operation: use op=${Object.keys(ops).join(', ')}`)
  if (!op.methods.includes((req.method ?? 'GET') as 'GET' | 'POST')) {
    res.setHeader('Allow', op.methods.join(', '))
    throw new ApiError(405, 'METHOD', `Use ${op.methods.join(' or ')} for op=${name}`)
  }
  if (op.limit) await rateLimit(req, op.limit.bucket, op.limit.max, op.limit.windowSec, op.limit.network)
  return op.run(req, res)
}
