import { ApiError } from '../util.js'

/** 2547XXXXXXXX / 2541XXXXXXXX from 07.., 01.., +254.. input. */
export function normalizePhone(p: unknown): string {
  const s = String(p ?? '').replace(/[\s\-()]/g, '').replace(/^\+/, '')
  let n = s
  if (/^0[17]\d{8}$/.test(s)) n = '254' + s.slice(1)
  else if (/^[17]\d{8}$/.test(s)) n = '254' + s
  if (!/^254[17]\d{8}$/.test(n)) throw new ApiError(400, 'BAD_PHONE', 'Enter a Kenyan phone number like 0712345678')
  return n
}
