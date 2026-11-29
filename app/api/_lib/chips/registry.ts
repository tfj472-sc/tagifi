import { ApiError } from '../util.js'
import type { ChipParams, ChipScheme } from './scheme.js'
import { staticSticker } from './static-sticker.js'
import { sun424 } from './sun424.js'
import { isVirtualUid } from './virtual.js'

/** Every chip kind the API verifies, in the order a tap is matched against them (the secure kind first). */
export const CHIP_SCHEMES: readonly ChipScheme[] = [sun424, staticSticker]

/** Every chip URL query parameter (picc, cmac, uid, sig). The app's lib/chip.ts keeps the same list. */
export const CHIP_URL_PARAMS: readonly string[] = CHIP_SCHEMES.flatMap((s) => s.params)

/** The scheme whose parameters are all present, or null. */
export const schemeFor = (p: ChipParams): ChipScheme | null => CHIP_SCHEMES.find((s) => s.params.every((k) => !!p[k])) ?? null

/**
 * Chip parameters from a full chip URL (https://app/t?picc=..&cmac=..), a hash-routed app URL
 * (https://app/#/t?picc=..), or the bare query string the app sends (picc=..&cmac=..).
 */
export function paramsFromUrl(u: string): URLSearchParams {
  const s = u.trim()
  if (s.length > 2048) throw new ApiError(400, 'BAD_URL', 'Invalid tap URL')
  const out = new URLSearchParams()
  const parts = s.includes('?') ? s.split('?').slice(1) : [s]
  for (const part of parts) for (const [k, v] of new URLSearchParams(part.split('#')[0])) if (!out.has(k)) out.set(k, v)
  return out
}

export interface VerifiedChip {
  scheme: ChipScheme
  uid: Buffer
  /** null: no hardware counter (the server supplies one) */
  counter: number | null
  chipHash: Buffer
  /** A simulator chip (UID prefix 0xFE). */
  virtual: boolean
}

/**
 * Verify a tap given as separate parameters and / or a URL (a parameter given on its own wins over the URL's).
 * Throws ApiError when no scheme's parameters are complete or the scheme's cryptography fails.
 */
export function verifyChip(input: ChipParams & { url?: string }): VerifiedChip {
  const p: ChipParams = {}
  for (const k of CHIP_URL_PARAMS) p[k] = input[k]
  if (input.url) {
    const fromUrl = paramsFromUrl(input.url)
    for (const k of CHIP_URL_PARAMS) p[k] ??= fromUrl.get(k) ?? undefined
  }
  const scheme = schemeFor(p)
  if (!scheme) throw new ApiError(400, 'NO_CHIP_DATA', `Provide url, or ${CHIP_SCHEMES.map((s) => s.params.join('+')).join(', or ')}`)
  const { uid, counter } = scheme.verify(p)
  return { scheme, uid, counter, chipHash: scheme.chipHash(uid), virtual: isVirtualUid(uid) }
}
