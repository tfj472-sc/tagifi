/**
 * Smile ID business verification (legacy v1 KYB, synchronous: no callback URL needed on Vercel).
 * POST {base}/v1/business_verification, signature = base64(HMAC-SHA256(SMILE_API_KEY, timestamp + partner_id +
 * "sid_request")). Kenya needs postal_code and postal_address (sandbox: 00000 / 0000). Only a summary is kept: the
 * directors and beneficial owners in the response (ID numbers, dates of birth) are dropped here.
 */
import { createHmac } from 'node:crypto'
import { ApiError } from '../../util.js'
import { smileConfig } from '../config.js'
import type { KybProvider, KybResult } from '../types.js'
import { namesMatch } from './registration.js'

export const smileSignature = (apiKey: string, partnerId: string, timestamp: string): string =>
  createHmac('sha256', apiKey).update(timestamp + partnerId + 'sid_request').digest('base64')

const STATUS: Record<string, KybResult['status']> = { '1012': 'verified', '1013': 'not_found', '2413': 'invalid', '1015': 'unavailable' }

export const smileKyb: KybProvider = {
  kind: 'smileid',
  async verify(r) {
    const c = smileConfig()
    if (!c) throw new ApiError(503, 'KYB_DISABLED', 'Smile ID is not configured')
    const timestamp = new Date().toISOString()
    const res = await fetch(`${c.base}/v1/business_verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner_id: c.partnerId,
        source_sdk: 'rest_api',
        source_sdk_version: '1.0.0',
        signature: smileSignature(c.apiKey, c.partnerId, timestamp),
        timestamp,
        country: 'KE',
        id_type: 'BUSINESS_REGISTRATION',
        id_number: r.registrationNumber,
        postal_code: r.postalCode ?? (c.sandbox ? '00000' : undefined),
        postal_address: r.postalAddress ?? (c.sandbox ? '0000' : undefined),
        partner_params: { job_id: r.jobId, job_type: 7, user_id: r.userId },
      }),
      signal: AbortSignal.timeout(25000),
    }).catch(() => null)
    const base = { provider: 'smileid' as const, simulated: false, jobRef: r.jobId, checkedAt: Date.now() }
    if (!res) return { ...base, status: 'unavailable' }
    const j = (await res.json().catch(() => ({}))) as { ResultCode?: string | number; company_information?: { legal_name?: string; status?: string; registration_date?: string } }
    const code = j.ResultCode === undefined ? undefined : String(j.ResultCode)
    const status = code ? (STATUS[code] ?? 'error') : res.status >= 500 ? 'unavailable' : 'error'
    const ci = j.company_information
    return {
      ...base,
      status,
      code,
      legalName: ci?.legal_name?.slice(0, 120),
      registryStatus: ci?.status?.slice(0, 40),
      registrationDate: ci?.registration_date?.slice(0, 20),
      nameMatch: ci?.legal_name ? namesMatch(ci.legal_name, r.companyName) : undefined,
    }
  },
}
