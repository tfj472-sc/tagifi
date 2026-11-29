import { getStore } from '../store.js'
import { hmac256, safeEqual, sha256 } from '../util.js'

/** One header value (first, if repeated), by lower-case name. */
export const headerValue = (headers: Record<string, string | string[] | undefined>, name: string): string | undefined => {
  const v = headers[name.toLowerCase()]
  return Array.isArray(v) ? v[0] : v
}

/** Hex HMAC-SHA256 of the raw body. */
export const hmacHex = (key: string | Buffer, raw: Buffer): string => hmac256(key, raw).toString('hex')

/**
 * Constant-time check that `given` (hex, optionally "sha256=..." as Meta sends it) is the HMAC-SHA256 of `raw` under
 * `key`. False for a missing header or key.
 */
export function verifyHmacHex(raw: Buffer, given: string | undefined, key: string | Buffer | undefined): boolean {
  if (!given || !key || (typeof key === 'string' && !key)) return false
  const hex = given.trim().replace(/^sha256=/i, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hex)) return false
  return safeEqual(Buffer.from(hex, 'hex'), hmac256(key, raw))
}

/** Constant-time comparison of a shared secret (e.g. a ?s= token), by hash so the lengths need not match. */
export const secretMatches = (given: string | undefined, secret: string | undefined): boolean =>
  !!given && !!secret && safeEqual(sha256(Buffer.from(given)), sha256(Buffer.from(secret)))

/** True the first time an event id is seen from `src` (providers retry; Meta for up to 7 days). */
export const firstDelivery = (src: string, eventId: string): Promise<boolean> =>
  getStore().setNX(`wh:${src}:${sha256(Buffer.from(eventId)).toString('hex').slice(0, 32)}`, 1, 7 * 24 * 3600)
