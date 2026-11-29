import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { ApiErrorCode } from '../../shared/api-contract.js'

/** An error the API answers with `{ ok: false, code, error: message }` and this HTTP status (see route() in http.ts). */
export class ApiError extends Error {
  constructor(public status: number, public code: ApiErrorCode, message: string) {
    super(message)
  }
}

export const sha256 = (...parts: Uint8Array[]): Buffer => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest()
}
export const hmac256 = (key: Uint8Array | string, ...parts: Uint8Array[]): Buffer => {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest()
}
export const safeEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && timingSafeEqual(a, b)

export function hexToBytes(hex: string, expectLen?: number): Buffer {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]*$/.test(hex) || hex.length % 2)
    throw new ApiError(400, 'BAD_HEX', 'Invalid hex string')
  const b = Buffer.from(hex, 'hex')
  if (expectLen !== undefined && b.length !== expectLen)
    throw new ApiError(400, 'BAD_HEX', `Expected ${expectLen} bytes of hex`)
  return b
}
export const bytesToHex = (b: Uint8Array): string => Buffer.from(b).toString('hex')

export const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64')
export const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url')

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function base58Encode(bytes: Uint8Array): string {
  let n = BigInt('0x' + (bytesToHex(bytes) || '0'))
  let s = ''
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s
    n /= 58n
  }
  for (const byte of bytes) {
    if (byte === 0) s = '1' + s
    else break
  }
  return s
}
/** Longest base58 string we ever decode: a 64-byte secret key is at most 88 characters. */
export const BASE58_MAX_CHARS = 128

export function base58Decode(str: string): Buffer {
  if (str.length > BASE58_MAX_CHARS) throw new Error('base58 input too long')
  let n = 0n
  for (const ch of str) {
    const i = B58.indexOf(ch)
    if (i < 0) throw new Error('bad base58')
    n = n * 58n + BigInt(i)
  }
  let hex = n.toString(16)
  if (hex.length % 2) hex = '0' + hex
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex')
  let zeros = 0
  for (const ch of str) {
    if (ch === '1') zeros++
    else break
  }
  return Buffer.concat([Buffer.alloc(zeros), body])
}

export const u32le = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}
export const u64le = (n: bigint | number): Buffer => {
  const b = Buffer.alloc(8)
  b.writeBigUInt64LE(BigInt(n))
  return b
}

/** chip_hash = sha256("HALISI-CHIP" || UID) for NTAG 424 DNA (SUN) chips, real and virtual. */
export const chipHashOf = (uid: Uint8Array): Buffer => sha256(Buffer.from('HALISI-CHIP'), uid)
/**
 * chip_hash of a plain (clonable) NTAG213/215 sticker: sha256("HALISI-CHIP-STATIC" || UID). A separate namespace,
 * so a static URL signed for a secure chip's UID (readable by any NFC reader) maps to a different item and can never
 * stand in for the secure chip. No collision with chipHashOf: SUN UIDs are 7 bytes, so their hash input is 18 bytes,
 * while a static input is at least 22 bytes.
 */
export const staticChipHashOf = (uid: Uint8Array): Buffer => sha256(Buffer.from('HALISI-CHIP-STATIC'), uid)

/** Invisible formatting characters that can disguise text: zero-width (U+200B..U+200F) and bidi controls (U+202A..U+202E, U+2066..U+2069). */
export const isInvisibleFormat = (c: number): boolean => (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)

/**
 * `s` without control characters (U+0000..U+001F, U+007F) and invisible formatting characters (zero-width, bidi
 * overrides), whitespace runs collapsed to one space, trimmed.
 */
export const cleanText = (s: string): string =>
  Array.from(s, (ch) => {
    const c = ch.charCodeAt(0)
    return c < 32 || c === 127 || isInvisibleFormat(c) ? ' ' : ch
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
