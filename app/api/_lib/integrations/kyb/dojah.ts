/**
 * Dojah Kenya KYB lookup: GET {base}/api/v1/ke/kyb/business?registration_type=&registration_number= with headers
 * Authorization: <DOJAH_SECRET_KEY> (no "Bearer") and AppId: <DOJAH_APP_ID>. Synchronous. Only a summary is kept.
 * Dojah publishes no Kenya sandbox numbers; the field names below follow its docs and are not verified live.
 */
import { ApiError } from '../../util.js'
import { dojahConfig } from '../config.js'
import type { KybProvider } from '../types.js'
import { namesMatch } from './registration.js'

const regType = (n: string): string => (n.startsWith('PVT') ? 'pvt' : n.startsWith('CPR') ? 'cpr' : n.startsWith('BN') ? 'bn' : n.startsWith('LLP') ? 'llp' : 'pvt')

export const dojahKyb: KybProvider = {
  kind: 'dojah',
  async verify(r) {
    const c = dojahConfig()
    if (!c) throw new ApiError(503, 'KYB_DISABLED', 'Dojah is not configured')
    const q = new URLSearchParams({ registration_type: regType(r.registrationNumber), registration_number: r.registrationNumber })
    const res = await fetch(`${c.base}/api/v1/ke/kyb/business?${q}`, {
      headers: { Authorization: c.secretKey, AppId: c.appId, Accept: 'application/json' },
      signal: AbortSignal.timeout(25000),
    }).catch(() => null)
    const base = { provider: 'dojah' as const, simulated: false, jobRef: r.jobId, checkedAt: Date.now() }
    if (!res) return { ...base, status: 'unavailable' }
    const j = (await res.json().catch(() => ({}))) as { entity?: Record<string, unknown>; error?: string }
    if (res.status >= 500) return { ...base, status: 'unavailable', code: String(res.status) }
    const e = j.entity
    if (!res.ok || !e) return { ...base, status: res.status === 404 || res.ok ? 'not_found' : 'error', code: String(res.status) }
    const name = [e.company_name, e.business_name, e.name].find((x) => typeof x === 'string') as string | undefined
    const st = [e.status, e.company_status].find((x) => typeof x === 'string') as string | undefined
    const date = [e.registration_date, e.date_of_registration].find((x) => typeof x === 'string') as string | undefined
    return { ...base, status: 'verified', code: String(res.status), legalName: name?.slice(0, 120), registryStatus: st?.slice(0, 40), registrationDate: date?.slice(0, 20), nameMatch: name ? namesMatch(name, r.companyName) : undefined }
  },
}
