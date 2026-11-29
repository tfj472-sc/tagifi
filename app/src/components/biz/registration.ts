/**
 * Client-side hints for the business application form. The API (app/api/_lib/integrations/kyb/registration.ts,
 * app/api/_lib/mpesa/phone.ts) is the authority and re-checks everything; these copies only let the form say what is
 * wrong before a request is spent (POST /api/biz?op=apply is rate-limited to 5 per 10 minutes).
 */
import type { BizApplication } from '../../../shared/api-contract'

export interface RegFormat {
  type: BizApplication['registrationType']
  re: RegExp
  example: string
  label: string
}

/** Kenyan BRS registration numbers, in the order the API tries them. */
export const REG_FORMATS: readonly RegFormat[] = [
  { type: 'PVT', re: /^PVT-[A-Z0-9]{6,12}$/, example: 'PVT-AB1234CD', label: 'Private company (2015 on)' },
  { type: 'CPR', re: /^CPR\/\d{4}\/\d{4,8}$/, example: 'CPR/2012/123456', label: 'Company (before 2015)' },
  { type: 'BN', re: /^BN[-/][A-Z0-9]{4,12}(\/\d{4,8})?$/, example: 'BN-AB12CD34', label: 'Business name' },
  { type: 'LLP', re: /^LLP-[A-Z0-9]{4,12}$/, example: 'LLP-AB12CD', label: 'Limited liability partnership' },
  { type: 'C', re: /^C\.?\d{3,8}$/, example: 'C.12345', label: 'Older company' },
]

/** Upper case, spaces removed: what the API stores. */
export const normalizeRegistration = (s: string): string => s.toUpperCase().replace(/\s+/g, '')

export const registrationFormat = (s: string): RegFormat | null => {
  const n = normalizeRegistration(s)
  return REG_FORMATS.find((f) => f.re.test(n)) ?? null
}

/** Company KRA PIN: a letter, nine digits, a letter (P051234567X). */
export const normalizeKraPin = (s: string): string => s.toUpperCase().replace(/\s+/g, '')
export const kraPinOk = (s: string): boolean => s.trim() === '' || /^[A-Z][0-9]{9}[A-Z]$/.test(normalizeKraPin(s))

/** A Kenyan mobile number in any common form (0712..., 712..., 254712..., +254 712 ...) -> +2547XXXXXXXX, or null. */
export function kenyanPhone(p: string): string | null {
  const s = p.replace(/[\s\-()]/g, '').replace(/^\+/, '')
  let n = s
  if (/^0[17]\d{8}$/.test(s)) n = `254${s.slice(1)}`
  else if (/^[17]\d{8}$/.test(s)) n = `254${s}`
  return /^254[17]\d{8}$/.test(n) ? `+${n}` : null
}

export const emailOk = (s: string): boolean => s.trim() === '' || (s.trim().length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()))

/** The registry outcomes of the mock KYB provider (Smile ID's sandbox numbers), shown when /api/health says kyb: mock. */
export const MOCK_KYB_NUMBERS: readonly { number: string; result: string }[] = [
  { number: 'CPR/0000/000000', result: 'found' },
  { number: 'CPR/0000/000001', result: 'not found' },
  { number: 'CPR/0000/000002', result: 'invalid' },
  { number: 'CPR/0000/000003', result: 'registry unavailable' },
]

/** Bytes in UTF-8: the program limits names and categories by bytes, not characters. */
export const utf8Len = (s: string): number => new TextEncoder().encode(s).length

/** The program's limits (register_issuer, register_item). */
export const ISSUER_NAME_MAX = 32
export const ITEM_NAME_MAX = 40
export const CATEGORY_MAX = 16

/** Cut a string to at most `max` UTF-8 bytes without splitting a character. */
export function clipBytes(s: string, max: number): string {
  let out = ''
  for (const ch of s) {
    if (utf8Len(out + ch) > max) break
    out += ch
  }
  return out
}
