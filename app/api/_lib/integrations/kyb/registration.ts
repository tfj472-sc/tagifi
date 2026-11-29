import { ApiError } from '../../util.js'

export type RegistrationType = 'PVT' | 'CPR' | 'BN' | 'LLP' | 'C'

/**
 * Kenyan business registration numbers (BRS). No official format specification was found, so the common forms are
 * accepted: PVT-XXXXXXX (companies since 2015), CPR/YYYY/NNNNNN (older companies), BN-XXXXXX or BN/YYYY/NNNNNN
 * (business names), LLP-XXXXXX, and the oldest C.NNNNN. Upper-cased, spaces removed.
 */
const FORMATS: Array<[RegistrationType, RegExp]> = [
  ['PVT', /^PVT-[A-Z0-9]{6,12}$/],
  ['CPR', /^CPR\/\d{4}\/\d{4,8}$/],
  ['BN', /^BN[-/][A-Z0-9]{4,12}(\/\d{4,8})?$/],
  ['LLP', /^LLP-[A-Z0-9]{4,12}$/],
  ['C', /^C\.?\d{3,8}$/],
]

export function parseRegistration(raw: unknown): { number: string; type: RegistrationType } {
  const n = typeof raw === 'string' ? raw.toUpperCase().replace(/\s+/g, '') : ''
  for (const [type, re] of FORMATS) if (re.test(n)) return { number: n, type }
  throw new ApiError(400, 'BAD_REGISTRATION', 'Enter the business registration number as on the certificate, e.g. PVT-AB1234CD or CPR/2012/123456')
}

/** Company KRA PIN: a letter, nine digits, a letter (e.g. P051234567X). */
export function parseKraPin(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const p = typeof raw === 'string' ? raw.toUpperCase().replace(/\s+/g, '') : ''
  if (!/^[A-Z][0-9]{9}[A-Z]$/.test(p)) throw new ApiError(400, 'BAD_KRA_PIN', 'A KRA PIN is a letter, nine digits and a letter, e.g. P051234567X')
  return p
}

const simplify = (s: string) =>
  s
    .toUpperCase()
    .replace(/\b(LIMITED|LTD|PLC|LLP|COMPANY|CO|THE)\b/g, '')
    .replace(/[^A-Z0-9]/g, '')

/** Whether two company names are the same once case, punctuation and "Ltd" / "Limited" are ignored. */
export const namesMatch = (a: string, b: string): boolean => simplify(a) !== '' && simplify(a) === simplify(b)
