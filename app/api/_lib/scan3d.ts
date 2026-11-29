/**
 * 3D scans of an item: a few photos -> a coloured point cloud (GLB) from a 3D scan service (integrations/scan3d/).
 * Served by /api/photo (?op=3d-start, 3d-status, 3d-model) so no serverless function is added.
 *
 * Who may start one: the same rule as the photo (photoRole: the current owner, or the approved issuer until the item
 * first changes hands), proven by an Ed25519 signature over scan3dMessage() with the photo's timestamp window. Each
 * signature is accepted once. Starting costs the service's compute, so it is rate-limited per IP, per item and per
 * server, and refused while the item's previous scan is still running.
 *
 * Store (no collision with other prefixes; items are base58, scan ids hex):
 *   scan3djob:<scanId>  StoredScan3d: TagiFi's own random scan id -> the provider's job id (server-side only), signer,
 *                       image hashes, status (cached for good once done or failed)
 *   scan3d:<item>       Scan3dPointer: the item's newest scan, and its newest finished one (the "current model")
 *   scan3dsig:<sha256(signer||message)>  a used signed request (until the timestamp window has passed); keyed on what
 *                       was signed, not on the signature bytes, so a re-encoded signature cannot pass as a new one
 * The provider's URL and job id never reach a response: browsers get the scan id and TagiFi's own model URL.
 */
import { randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import type { Scan3dKind, Scan3dStartResponse, Scan3dStatus, Scan3dStatusResponse } from '../../shared/api-contract.js'
import { scan3dAdapter, scan3dProvider } from './integrations/registry.js'
import { isGlb } from './integrations/scan3d/glb.js'
import type { Scan3dImage, Scan3dJobStatus, Scan3dMime } from './integrations/scan3d/provider.js'
import { ipNetwork } from './http.js'
import { checkTs, itemInfo, normalizeItem, photoRole, PHOTO_TS_FUTURE_SKEW_MS, PHOTO_TS_WINDOW_MS, signatureBytes, signerKey, type PhotoRole } from './photo.js'
import { getStore, type Store } from './store.js'
import { ApiError, bytesToHex, sha256 } from './util.js'

export const SCAN3D_MIN_IMAGES = 2
export const SCAN3D_MAX_IMAGES = 8
/** Largest accepted photo, decoded. */
export const SCAN3D_IMAGE_MAX_BYTES = 600 * 1024
/** Request body limit of ?op=3d-start only (Vercel accepts 4.5 MB). */
export const SCAN3D_BODY_LIMIT = 4 * 1024 * 1024
/** Largest model served (Vercel's response limit is 4.5 MB; the Modal service's models are ~3.2 MB). */
export const SCAN3D_MODEL_MAX_BYTES = 4 * 1024 * 1024
/** A running scan's status is asked from the provider at most this often (more polls get the stored status). */
export const SCAN3D_POLL_MIN_MS = 2000
/** A scan that has not finished after this long is given up (the Modal job's own timeout is 15 minutes). */
export const SCAN3D_STALE_MS = 20 * 60 * 1000
/** Scan records and pointers are kept this long. */
export const SCAN3D_RECORD_TTL_SEC = 400 * 86400

export interface Scan3dLimits {
  /** Started scans per IP per hour (counted once a request is authorized). */
  ipPerHour: number
  itemPerHour: number
  itemPerDay: number
  /** All started scans on this server per day (the service's credit). */
  globalPerDay: number
}
/** The real service spends credit; the mock is free, so the simulator allows more (UI testing). */
export const SCAN3D_LIMITS: Record<Scan3dKind, Scan3dLimits> = {
  modal: { ipPerHour: 6, itemPerHour: 3, itemPerDay: 10, globalPerDay: 100 },
  mock: { ipPerHour: 60, itemPerHour: 30, itemPerDay: 200, globalPerDay: 2000 },
}

/** The exact UTF-8 message the owner or issuer signs (same text as app/src/lib/scan3d.ts). */
export const scan3dMessage = (item: string, imageHashes: string[], ts: number): string =>
  `TagiFi 3D v1\nitem:${item}\nimages:${imageHashes.join(',')}\nts:${ts}`

export const scan3dKey = (item: string): string => `scan3d:${item}`
export const scan3dJobKey = (scanId: string): string => `scan3djob:${scanId}`
/** The replay key of a signed request: its signer and message (an Ed25519 signature has more than one valid encoding). */
const sigKey = (signer: Uint8Array, msg: Uint8Array): string => `scan3dsig:${bytesToHex(sha256(signer, msg))}`
/** A used signature is remembered until its timestamp can no longer pass checkTs. */
const SIG_TTL_SEC = Math.ceil((PHOTO_TS_WINDOW_MS + PHOTO_TS_FUTURE_SKEW_MS) / 1000) + 60

/** What the store keeps under scan3djob:<scanId>. Never sent as is: view() builds the response. */
export interface StoredScan3d {
  v: 1
  scanId: string
  item: string
  provider: Scan3dKind
  /** The provider's job id: server-side only. */
  jobId: string
  /** base58 wallet that signed the request, and its role then. */
  by: string
  role: PhotoRole
  /** The signed timestamp, unix ms. */
  ts: number
  imageHashes: string[]
  status: Scan3dStatus
  createdAt: number
  /** When the provider was last asked. */
  checkedAt: number
  finishedAt?: number
  sha256?: string
  bytes?: number
  points?: number
  error?: string
}

/** What the store keeps under scan3d:<item>. */
export interface Scan3dPointer {
  latest: string
  latestAt: number
  /** The newest scan (by start time) that finished with a model. */
  model?: string
  modelAt?: number
}

let clock = (): number => Date.now()
/** Replace the clock (tests). Null restores Date.now. */
export function setScan3dClock(fn: (() => number) | null): void {
  clock = fn ?? (() => Date.now())
}

const SCAN_ID = /^[0-9a-f]{32}$/
const SHA256_HEX = /^[0-9a-f]{64}$/
const finished = (r: StoredScan3d): boolean => r.status === 'done' || r.status === 'error'
const noScan = () => new ApiError(404, 'NO_SCAN', 'This item has no 3D scan')
const MB = 1024 * 1024

// ---- photos ----

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_DATA_URL_CHARS = 'data:image/jpeg;base64,'.length + Math.ceil(SCAN3D_IMAGE_MAX_BYTES / 3) * 4
const DATA_URL = /^data:(image\/(?:jpeg|webp|png));base64,([A-Za-z0-9+/]*={0,2})$/
const MIME_NAME: Record<Scan3dMime, string> = { 'image/jpeg': 'a JPEG', 'image/png': 'a PNG', 'image/webp': 'a WebP' }

function magicMatches(mime: Scan3dMime, b: Buffer): boolean {
  if (mime === 'image/jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  if (mime === 'image/png') return b.length >= 8 && b.subarray(0, 8).equals(PNG_SIG)
  return b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
}

/** Check the photos: 2..8 JPEG / PNG / WebP data URLs, each <= 600 KB decoded, canonical base64, magic bytes, all different. */
export function parseScanImages(v: unknown): Scan3dImage[] {
  if (!Array.isArray(v) || v.length < SCAN3D_MIN_IMAGES || v.length > SCAN3D_MAX_IMAGES)
    throw new ApiError(400, 'BAD_IMAGE_COUNT', `Send ${SCAN3D_MIN_IMAGES} to ${SCAN3D_MAX_IMAGES} photos of the item (4 to 8 from different sides work best)`)
  const seen = new Set<string>()
  return v.map((x: unknown, i) => {
    const n = i + 1
    if (typeof x !== 'string') throw new ApiError(400, 'BAD_IMAGE', `Photo ${n} must be a JPEG, PNG or WebP data URL`)
    if (x.length > MAX_DATA_URL_CHARS) throw new ApiError(413, 'IMAGE_TOO_LARGE', `Photo ${n} is too large (600 KB at most)`) // before any regex
    const m = DATA_URL.exec(x)
    if (!m) throw new ApiError(400, 'BAD_IMAGE', `Photo ${n} must be a JPEG, PNG or WebP data URL`)
    const mime = m[1] as Scan3dMime
    const b64 = m[2]
    if (!b64.length || b64.length % 4) throw new ApiError(400, 'BAD_IMAGE', `Photo ${n}: the image data is not valid base64`)
    const bytes = Buffer.from(b64, 'base64')
    if (bytes.toString('base64') !== b64) throw new ApiError(400, 'BAD_IMAGE', `Photo ${n}: the image data is not valid base64`)
    if (bytes.length > SCAN3D_IMAGE_MAX_BYTES) throw new ApiError(413, 'IMAGE_TOO_LARGE', `Photo ${n} is too large (600 KB at most)`)
    if (!magicMatches(mime, bytes)) throw new ApiError(400, 'BAD_IMAGE', `Photo ${n} is not ${MIME_NAME[mime]} image`)
    const hash = bytesToHex(sha256(bytes))
    if (seen.has(hash)) throw new ApiError(400, 'BAD_IMAGE', `Photo ${n} is the same as an earlier one. Take each photo from a different side.`)
    seen.add(hash)
    return { mime, b64, bytes: bytes.length, sha256: hash }
  })
}

// ---- store helpers ----

async function loadScan(scanId: string): Promise<StoredScan3d | null> {
  const r = await getStore().get<StoredScan3d>(scan3dJobKey(scanId))
  return r && r.v === 1 && r.scanId === scanId ? r : null
}

/** Read-modify-write of an item's pointer (compare-and-set, a few tries). `fn` returning null means no change. */
async function updatePointer(store: Store, item: string, fn: (p: Scan3dPointer | null) => Scan3dPointer | null): Promise<void> {
  const key = scan3dKey(item)
  for (let i = 0; i < 5; i++) {
    const cur = await store.get<Scan3dPointer>(key)
    const next = fn(cur)
    if (!next) return
    if (await store.cas(key, cur, next, SCAN3D_RECORD_TTL_SEC)) return
  }
}

/** Write `next` over `prev` unless someone else changed the record meanwhile (then their version wins). */
async function save(prev: StoredScan3d, next: StoredScan3d): Promise<StoredScan3d> {
  const store = getStore()
  if (!(await store.cas(scan3dJobKey(prev.scanId), prev, next, SCAN3D_RECORD_TTL_SEC))) return (await loadScan(prev.scanId)) ?? prev
  if (next.status === 'done' && prev.status !== 'done')
    await updatePointer(store, next.item, (p) => {
      if (p?.model && (p.modelAt ?? 0) > next.createdAt) return null // a newer scan already finished
      return { ...(p ?? { latest: next.scanId, latestAt: next.createdAt }), model: next.scanId, modelAt: next.createdAt }
    })
  return next
}

function applyStatus(rec: StoredScan3d, s: Scan3dJobStatus, now: number): StoredScan3d {
  const base: StoredScan3d = { ...rec, checkedAt: now }
  if (s.status === 'done') {
    const bytes = s.bytes
    if (typeof s.sha256 !== 'string' || !SHA256_HEX.test(s.sha256) || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0)
      return { ...base, status: 'error', error: 'The 3D scan service returned an invalid result', finishedAt: now }
    if (bytes > SCAN3D_MODEL_MAX_BYTES)
      return { ...base, status: 'error', error: `The 3D model is too large to show (${(bytes / MB).toFixed(1)} MB; ${SCAN3D_MODEL_MAX_BYTES / MB} MB at most)`, finishedAt: now }
    const points = typeof s.points === 'number' && Number.isSafeInteger(s.points) && s.points >= 0 ? s.points : undefined
    return { ...base, status: 'done', sha256: s.sha256, bytes, points, finishedAt: now }
  }
  if (s.status === 'error') return { ...base, status: 'error', error: (s.error || 'The 3D reconstruction failed').slice(0, 200), finishedAt: now }
  return { ...base, status: s.status === 'running' ? 'running' : 'queued' }
}

/** The record, with the provider asked again when it has not finished (at most every SCAN3D_POLL_MIN_MS). */
async function refresh(rec: StoredScan3d, now: number): Promise<StoredScan3d> {
  if (finished(rec)) return rec
  if (now - rec.createdAt > SCAN3D_STALE_MS)
    return save(rec, { ...rec, status: 'error', error: 'The 3D scan took too long and was stopped. Try again.', checkedAt: now, finishedAt: now })
  if (now - rec.checkedAt < SCAN3D_POLL_MIN_MS) return rec
  let s: Scan3dJobStatus
  try {
    s = await scan3dAdapter(rec.provider).status(rec.jobId)
  } catch (err) {
    // the service is unreachable or misconfigured right now: keep the last known status (stale scans end above)
    if (err instanceof ApiError) return save(rec, { ...rec, checkedAt: now })
    throw err
  }
  return save(rec, applyStatus(rec, s, now))
}

async function hit(store: Store, key: string, max: number, windowSec: number, msg: string): Promise<void> {
  if ((await store.incr(key, windowSec)) > max) throw new ApiError(429, 'RATE_LIMITED', msg)
}

// ---- operations ----

/**
 * POST /api/photo?op=3d-start body: {item, images, ts, signer, signature}. Cheap checks and the signature first, then
 * the chain read, then the limits, and only then the provider, so a refused request never costs a scan.
 */
export async function start3dScan(b: Record<string, unknown>, ip: string): Promise<Scan3dStartResponse> {
  const provider = scan3dProvider()
  const now = clock()
  const item = normalizeItem(b.item)
  const signer = signerKey(b.signer)
  const ts = checkTs(b.ts, now, '3D scan')
  const signature = signatureBytes(b.signature, '3D scan')
  const images = parseScanImages(b.images)
  const hashes = images.map((i) => i.sha256)
  const msg = Buffer.from(scan3dMessage(item, hashes, ts), 'utf8')
  if (!nacl.sign.detached.verify(msg, signature, signer.bytes)) throw new ApiError(401, 'BAD_SIGNATURE', 'The 3D scan signature is not valid')

  const store = getStore()
  if (!(await store.setNX(sigKey(signer.bytes, msg), ts, SIG_TTL_SEC)))
    throw new ApiError(409, 'REPLAY', 'This signed 3D scan request was already used. Sign it again.')

  const info = await itemInfo(item)
  if (!info) throw new ApiError(404, 'NO_ITEM', 'This item is not registered')
  const role = photoRole(info, signer.base58)
  if (!role) throw new ApiError(403, 'NOT_ALLOWED', "Only the item's owner (or its approved issuer, until the item first changes hands) can start a 3D scan")

  const ptr = await store.get<Scan3dPointer>(scan3dKey(item))
  const prev = ptr ? await loadScan(ptr.latest) : null
  if (prev && !finished(await refresh(prev, now)))
    throw new ApiError(409, 'SCAN3D_IN_PROGRESS', 'A 3D scan of this item is still running. Wait for it to finish.')

  const L = SCAN3D_LIMITS[provider.kind]
  // by the client's network (an IPv6 /64), so rotating addresses within one subscriber's /64 does not help
  await hit(store, `rl:scan3d-ip:${ipNetwork(ip)}`, L.ipPerHour, 3600, 'Too many 3D scans from this network. Try again in an hour.')
  await hit(store, `rl:scan3d-item-h:${item}`, L.itemPerHour, 3600, `This item reached its limit of ${L.itemPerHour} 3D scans this hour. Try again later.`)
  await hit(store, `rl:scan3d-item-d:${item}`, L.itemPerDay, 86400, `This item reached its limit of ${L.itemPerDay} 3D scans today. Try again tomorrow.`)
  await hit(store, 'rl:scan3d-all-d', L.globalPerDay, 86400, '3D scans reached their daily limit on this server. Try again tomorrow.')

  const job = await provider.start(images)
  const scanId = randomBytes(16).toString('hex')
  const rec: StoredScan3d = {
    v: 1,
    scanId,
    item,
    provider: provider.kind,
    jobId: job.jobId,
    by: signer.base58,
    role,
    ts,
    imageHashes: hashes,
    status: job.status === 'running' ? 'running' : 'queued',
    createdAt: now,
    checkedAt: now,
  }
  await store.set(scan3dJobKey(scanId), rec, SCAN3D_RECORD_TTL_SEC)
  await updatePointer(store, item, (p) => ({ ...(p ?? {}), latest: scanId, latestAt: now }))
  return { scanId, status: rec.status }
}

export interface Scan3dQuery {
  item?: string
  scan?: string
}

function scanIdOf(v: unknown): string {
  if (typeof v !== 'string' || !SCAN_ID.test(v)) throw new ApiError(400, 'BAD_SCAN', 'scan must be a 3D scan id')
  return v
}

/**
 * The scan a query names, fresh. ?scan=: that scan. ?item=: the item's current model (its newest finished scan),
 * else its newest scan; `latest` is a newer scan than the one shown, if any. `current`: the shown scan is the item's
 * current model (its model URL can then name the item).
 */
async function resolve(q: Scan3dQuery, now: number): Promise<{ shown: StoredScan3d; latest: StoredScan3d | null; current: boolean }> {
  const store = getStore()
  if (q.scan !== undefined) {
    const rec = await loadScan(scanIdOf(q.scan))
    if (!rec) throw new ApiError(404, 'NO_SCAN', 'No such 3D scan')
    const fresh = await refresh(rec, now)
    const ptr = await store.get<Scan3dPointer>(scan3dKey(fresh.item))
    return { shown: fresh, latest: null, current: ptr?.model === fresh.scanId }
  }
  const item = normalizeItem(q.item)
  let ptr = await store.get<Scan3dPointer>(scan3dKey(item))
  if (!ptr) throw noScan()
  let latest = await loadScan(ptr.latest)
  if (latest && !finished(latest)) {
    latest = await refresh(latest, now)
    if (latest.status === 'done') ptr = (await store.get<Scan3dPointer>(scan3dKey(item))) ?? ptr
  }
  const model = !ptr.model ? null : ptr.model === latest?.scanId ? latest : await loadScan(ptr.model)
  const shown = model ?? latest
  if (!shown) throw noScan()
  return { shown, latest: latest && latest.scanId !== shown.scanId ? latest : null, current: shown.scanId === ptr.model }
}

/** TagiFi's URL of a finished scan's model (versioned by its sha256, so it can be cached for a day). */
export const model3dPath = (rec: Pick<StoredScan3d, 'item' | 'scanId' | 'sha256'>, current: boolean): string =>
  current ? `/api/photo?op=3d-model&item=${rec.item}&v=${rec.sha256}` : `/api/photo?op=3d-model&scan=${rec.scanId}&v=${rec.sha256}`

function view(rec: StoredScan3d, current: boolean, latest: StoredScan3d | null): Scan3dStatusResponse {
  const out: Scan3dStatusResponse = {
    scanId: rec.scanId,
    item: rec.item,
    status: rec.status,
    createdAt: rec.createdAt,
    images: rec.imageHashes.length,
    simulated: rec.provider === 'mock',
  }
  if (rec.status === 'done' && rec.sha256) {
    out.sha256 = rec.sha256
    out.bytes = rec.bytes
    if (rec.points !== undefined) out.points = rec.points
    out.modelPath = model3dPath(rec, current)
  }
  if (rec.finishedAt !== undefined) out.finishedAt = rec.finishedAt
  if (rec.status === 'error') out.error = rec.error ?? 'The 3D scan failed'
  if (latest) out.latest = { scanId: latest.scanId, status: latest.status }
  return out
}

/** GET /api/photo?op=3d-status. `cacheable`: nothing in the answer can change any more except by a new scan. */
export async function get3dStatus(q: Scan3dQuery): Promise<{ status: Scan3dStatusResponse; cacheable: boolean }> {
  const { shown, latest, current } = await resolve(q, clock())
  return { status: view(shown, current, latest), cacheable: finished(shown) && (!latest || finished(latest)) }
}

/** The finished scan GET /api/photo?op=3d-model serves (SCAN3D_NOT_READY / SCAN3D_FAILED otherwise). */
export async function model3dScan(q: Scan3dQuery): Promise<StoredScan3d & { sha256: string }> {
  const { shown } = await resolve(q, clock())
  if (shown.status === 'done' && shown.sha256) return shown as StoredScan3d & { sha256: string }
  if (shown.status === 'error') throw new ApiError(409, 'SCAN3D_FAILED', `This 3D scan failed: ${shown.error ?? 'unknown error'}`)
  throw new ApiError(409, 'SCAN3D_NOT_READY', 'The 3D model is not ready yet')
}

/** The model's bytes from the provider, checked against the sha256 the provider reported when the scan finished. */
export async function fetch3dModel(rec: StoredScan3d & { sha256: string }): Promise<Buffer> {
  if ((rec.bytes ?? 0) > SCAN3D_MODEL_MAX_BYTES)
    throw new ApiError(502, 'MODEL_TOO_LARGE', `The 3D model is too large to show (${SCAN3D_MODEL_MAX_BYTES / MB} MB at most)`)
  const bytes = await scan3dAdapter(rec.provider).fetchModel(rec.jobId, SCAN3D_MODEL_MAX_BYTES)
  if (bytes.length > SCAN3D_MODEL_MAX_BYTES)
    throw new ApiError(502, 'MODEL_TOO_LARGE', `The 3D model is too large to show (${SCAN3D_MODEL_MAX_BYTES / MB} MB at most)`)
  if (bytesToHex(sha256(bytes)) !== rec.sha256 || !isGlb(bytes)) throw new ApiError(502, 'SCAN3D_INTEGRITY', 'The 3D model failed its integrity check')
  return bytes
}
