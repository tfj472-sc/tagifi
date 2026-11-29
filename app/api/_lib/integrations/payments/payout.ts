/**
 * Seller payouts for orders paid with M-Pesa (the money lands on the platform shortcode). Off by default
 * (PAYOUT_PROVIDER). mock: records a simulated payout, no money moves. daraja: Daraja B2C
 * (POST {base}/mpesa/b2c/v3/paymentrequest, CommandID BusinessPayment) from MPESA_B2C_SHORTCODE with
 * MPESA_INITIATOR_NAME and MPESA_SECURITY_CREDENTIAL (the initiator password RSA-encrypted with Safaricom's
 * certificate, generated on the Daraja portal); the result arrives at MPESA_B2C_RESULT_URL
 * (/api/mpesa?op=payout-result&s=<MPESA_CALLBACK_SECRET>). Sandbox only until a B2C shortcode exists.
 */
import { randomBytes } from 'node:crypto'
import { darajaToken } from '../../mpesa/daraja.js'
import { simEnabled } from '../../config.js'
import { getStore } from '../../store.js'
import { ApiError } from '../../util.js'
import { b2cConfig } from '../config.js'
import { maskPhone } from '../messaging/templates.js'
import type { PayoutProvider, PayoutRecord } from '../types.js'

export const payoutKey = (orderId: string) => `payout:${orderId}`
export const payoutRefKey = (ref: string) => `payout-ref:${ref}`
export const PAYOUT_TTL = 90 * 24 * 3600

export const mockPayout: PayoutProvider = {
  kind: 'mock',
  async send(r) {
    if (!simEnabled()) throw new ApiError(503, 'PAYOUT_DISABLED', 'Simulated payouts need the simulator (HALISI_ENABLE_SIM=1)')
    return { orderId: r.orderId, provider: 'mock', status: 'simulated', amountKes: r.amountKes, phoneMasked: maskPhone(`+${r.phone}`), ref: `B2C_MOCK_${randomBytes(5).toString('hex').toUpperCase()}`, at: Date.now() }
  },
}

export function b2cBody(c: NonNullable<ReturnType<typeof b2cConfig>>, r: { originatorId: string; phone: string; amountKes: number; remarks: string; orderId: string }) {
  return {
    OriginatorConversationID: r.originatorId,
    InitiatorName: c.initiatorName,
    SecurityCredential: c.securityCredential,
    CommandID: 'BusinessPayment',
    Amount: r.amountKes,
    PartyA: c.shortcode,
    PartyB: r.phone,
    Remarks: r.remarks.slice(0, 100).padEnd(2, '.'),
    QueueTimeOutURL: c.timeoutUrl,
    ResultURL: c.resultUrl,
    Occassion: r.orderId.slice(0, 100), // Daraja's spelling
  }
}

export const darajaPayout: PayoutProvider = {
  kind: 'daraja',
  async send(r) {
    const c = b2cConfig()
    if (!c) throw new ApiError(503, 'PAYOUT_DISABLED', 'Daraja B2C is not configured')
    const originatorId = `tagifi-${randomBytes(10).toString('hex')}`
    const token = await darajaToken(c)
    const res = await fetch(`${c.base}/mpesa/b2c/v3/paymentrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(b2cBody(c, { originatorId, phone: r.phone, amountKes: r.amountKes, remarks: r.remarks, orderId: r.orderId })),
      signal: AbortSignal.timeout(20000),
    })
    const j = (await res.json().catch(() => ({}))) as { ResponseCode?: string; ConversationID?: string; errorMessage?: string; ResponseDescription?: string }
    const rec: PayoutRecord = { orderId: r.orderId, provider: 'daraja', status: 'pending', amountKes: r.amountKes, phoneMasked: maskPhone(`+${r.phone}`), ref: originatorId, at: Date.now() }
    if (!res.ok || j.ResponseCode !== '0') return { ...rec, status: 'failed', reason: String(j.errorMessage ?? j.ResponseDescription ?? res.status).slice(0, 120) }
    await getStore().set(payoutRefKey(originatorId), r.orderId, PAYOUT_TTL)
    return rec
  },
}

/** A Daraja B2C result body -> the payout it settles (null when unknown or malformed). */
export async function handlePayoutResult(body: unknown): Promise<PayoutRecord | null> {
  const res = (body as { Result?: { ResultCode?: number | string; ResultDesc?: string; OriginatorConversationID?: string; TransactionID?: string } })?.Result
  const ref = res?.OriginatorConversationID
  if (!res || typeof ref !== 'string') throw new ApiError(400, 'BAD_CALLBACK', 'Malformed B2C result')
  const store = getStore()
  const orderId = await store.get<string>(payoutRefKey(ref))
  if (!orderId) return null
  const rec = await store.get<PayoutRecord>(payoutKey(orderId))
  if (!rec || rec.status !== 'pending') return rec
  const next: PayoutRecord =
    Number(res.ResultCode) === 0
      ? { ...rec, status: 'paid', ref: typeof res.TransactionID === 'string' ? res.TransactionID.slice(0, 40) : rec.ref, at: Date.now() }
      : { ...rec, status: 'failed', reason: String(res.ResultDesc ?? 'B2C failed').slice(0, 120), at: Date.now() }
  await store.set(payoutKey(orderId), next, PAYOUT_TTL)
  return next
}
