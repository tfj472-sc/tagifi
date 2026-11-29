import { mpesaConfig } from '../config.js'
import { getStore } from '../store.js'
import { ApiError, safeEqual, sha256 } from '../util.js'
import { paidAttestation } from './oracle.js'
import type { MpesaStatus, PaymentProvider } from './provider.js'

// Safaricom Daraja (Lipa Na M-Pesa Online): STK push, callback and STK query. Daraja's callback is unsigned, so it is
// only a hint; the status is decided by Daraja's STK query, and only then does the oracle sign.

export interface MpesaRecord {
  sale: string
  buyer: string
  amountKes: number
  phone: string
  status: 'pending' | 'paid' | 'failed'
  receipt?: string
  reason?: string
  createdAt: number
  queriedAt?: number
}

/** What a Daraja callback reported. Only a hint: the status is decided by Daraja's STK query. */
interface CallbackHint {
  ok: boolean
  receipt?: string
  desc?: string
  at: number
}

const QUERY_EVERY_MS = 10_000 // Daraja sandbox rate limits
const RECORD_TTL = 24 * 3600
const STK_PER_PHONE = { limit: 3, windowSec: 600 }

const recKey = (id: string) => `mpesa:${id}`
const hintKey = (id: string) => `mpesa-hint:${id}`
const receiptKey = (id: string) => `mpesa-rcpt:${id}`

type DarajaConfig = ReturnType<typeof mpesaConfig>

/** Live Daraja needs the callback secret: without it anyone could post a fake callback. */
function liveConfig(): DarajaConfig {
  const c = mpesaConfig()
  if (!c.callbackSecret) throw new ApiError(503, 'MISCONFIGURED', 'Server is not configured: MPESA_CALLBACK_SECRET is required with Daraja')
  return c
}

/** A Daraja OAuth token (client credentials). Also used by the B2C payout adapter. */
export async function darajaToken(c: Pick<DarajaConfig, 'base' | 'consumerKey' | 'consumerSecret'>): Promise<string> {
  const r = await fetch(`${c.base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString('base64') },
    signal: AbortSignal.timeout(15000),
  })
  const j = (await r.json().catch(() => ({}))) as { access_token?: string }
  if (!r.ok || !j.access_token) throw new ApiError(502, 'MPESA_AUTH', 'M-Pesa authentication failed')
  return j.access_token
}

/** Daraja timestamp YYYYMMDDHHmmss in East Africa Time (UTC+3), as used in the STK password. */
export const timestamp = (now = Date.now()): string =>
  new Date(now + 3 * 3600_000).toISOString().replace(/\D/g, '').slice(0, 14)

/** The STK password: base64(shortcode || passkey || timestamp). */
const stkPassword = (c: { shortcode: string; passkey?: string }, ts: string): string =>
  Buffer.from(`${c.shortcode}${c.passkey}${ts}`).toString('base64')

/** Daraja STK push body (Lipa Na M-Pesa Online, CustomerPayBillOnline). */
export function stkPushBody(c: { shortcode: string; passkey?: string; callbackUrl?: string }, f: { sale: string; phone: string; amountKes: number; ts: string }) {
  return {
    BusinessShortCode: c.shortcode,
    Password: stkPassword(c, f.ts),
    Timestamp: f.ts,
    TransactionType: 'CustomerPayBillOnline',
    Amount: f.amountKes,
    PartyA: f.phone,
    PartyB: c.shortcode,
    PhoneNumber: f.phone,
    CallBackURL: c.callbackUrl,
    AccountReference: ('TAGIFI' + f.sale.slice(0, 6)).slice(0, 12), // Daraja: max 12 characters (shown on the buyer's phone)
    TransactionDesc: 'TagiFi sale', // Daraja: max 13 characters (shown on the buyer's phone)
  }
}

/** Constant-time check of the ?s= secret on the callback URL. Live Daraja requires the secret. */
export function checkCallbackSecret(given: string | undefined): void {
  const secret = liveConfig().callbackSecret!
  if (!given || !safeEqual(sha256(Buffer.from(given)), sha256(Buffer.from(secret))))
    throw new ApiError(403, 'FORBIDDEN', 'Bad callback secret')
}

/**
 * Daraja callback body -> a hint for that checkout. It never marks a payment as paid by itself: the status query asks
 * Daraja (STK query) first. Returns true when a known pending checkout got its first hint.
 */
export async function handleCallback(body: unknown): Promise<boolean> {
  const cb = (body as { Body?: { stkCallback?: Record<string, unknown> } })?.Body?.stkCallback
  const id = cb?.CheckoutRequestID
  if (!cb || typeof id !== 'string') throw new ApiError(400, 'BAD_CALLBACK', 'Malformed callback')
  const store = getStore()
  const rec = await store.get<MpesaRecord>(recKey(id))
  if (!rec || rec.status !== 'pending') return false
  let hint: CallbackHint
  if (Number(cb.ResultCode) !== 0) {
    hint = { ok: false, desc: String(cb.ResultDesc ?? 'Payment failed'), at: Date.now() }
  } else {
    const items = ((cb.CallbackMetadata as { Item?: { Name: string; Value?: unknown }[] } | undefined)?.Item ?? [])
    const get = (n: string) => items.find((i) => i.Name === n)?.Value
    const receipt = get('MpesaReceiptNumber')
    const amount = Number(get('Amount'))
    if (typeof receipt !== 'string' || !/^[A-Z0-9]{6,20}$/.test(receipt)) hint = { ok: false, desc: 'No receipt in callback', at: Date.now() }
    else if (amount !== rec.amountKes) hint = { ok: false, desc: `Paid ${amount} KES, expected ${rec.amountKes}`, at: Date.now() }
    else hint = { ok: true, receipt, at: Date.now() }
  }
  return store.setNX(hintKey(id), hint, RECORD_TTL)
}

/**
 * Ask Daraja for the result of this checkout (the source of truth). ResultCode 0 means the customer approved the
 * prompt for exactly rec.amountKes: an STK push amount is fixed by our request, and the query response carries no
 * amount to compare. The receipt is fixed once per checkout (first writer wins), so one payment has one receipt hash.
 */
async function queryDaraja(id: string, rec: MpesaRecord, hint: CallbackHint | null): Promise<void> {
  const c = liveConfig()
  const store = getStore()
  try {
    const token = await darajaToken(c)
    const ts = timestamp()
    const r = await fetch(`${c.base}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: c.shortcode,
        Password: stkPassword(c, ts),
        Timestamp: ts,
        CheckoutRequestID: id,
      }),
      signal: AbortSignal.timeout(15000),
    })
    const j = (await r.json().catch(() => ({}))) as { ResultCode?: string | number; ResultDesc?: string; CheckoutRequestID?: string }
    if (j.ResultCode === undefined || j.ResultCode === null) return // still processing
    if (j.CheckoutRequestID !== undefined && j.CheckoutRequestID !== id) return
    if (Number(j.ResultCode) === 0) {
      const fallback = 'QRY' + sha256(Buffer.from(id)).toString('hex').slice(0, 8).toUpperCase()
      await store.setNX(receiptKey(id), hint?.ok && hint.receipt ? hint.receipt : fallback, RECORD_TTL)
      rec.status = 'paid'
      rec.receipt = (await store.get<string>(receiptKey(id))) ?? undefined
    } else {
      rec.status = 'failed'
      rec.reason = j.ResultDesc ?? hint?.desc ?? 'Payment failed'
    }
    await store.set(recKey(id), rec, RECORD_TTL)
  } catch {
    /* keep pending */
  }
}

export const darajaProvider: PaymentProvider = {
  async start({ sale, buyer, phone, amountKes }) {
    const c = liveConfig()
    // At most a few payment prompts per phone number, whoever asks.
    const n = await getStore().incr(`rl:stk-phone:${sha256(Buffer.from(phone)).toString('hex').slice(0, 32)}`, STK_PER_PHONE.windowSec)
    if (n > STK_PER_PHONE.limit) throw new ApiError(429, 'RATE_LIMITED', 'Too many payment requests for this phone number. Try again later.')
    const token = await darajaToken(c)
    const ts = timestamp()
    const callbackUrl = `${c.callbackUrl}${c.callbackUrl!.includes('?') ? '&' : '?'}s=${encodeURIComponent(c.callbackSecret!)}`
    const r = await fetch(`${c.base}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(stkPushBody({ ...c, callbackUrl }, { sale, phone, amountKes, ts })),
      signal: AbortSignal.timeout(20000),
    })
    const j = (await r.json().catch(() => ({}))) as { CheckoutRequestID?: string; ResponseCode?: string; errorMessage?: string; ResponseDescription?: string }
    if (!r.ok || j.ResponseCode !== '0' || !j.CheckoutRequestID)
      throw new ApiError(502, 'MPESA_STK', `M-Pesa rejected the request: ${j.errorMessage ?? j.ResponseDescription ?? r.status}`)
    const rec: MpesaRecord = { sale, buyer, amountKes, phone, status: 'pending', createdAt: Date.now() }
    await getStore().set(recKey(j.CheckoutRequestID), rec, RECORD_TTL)
    return { checkoutRequestId: j.CheckoutRequestID, mock: false }
  },

  async status(id): Promise<MpesaStatus> {
    liveConfig()
    const store = getStore()
    const rec = await store.get<MpesaRecord>(recKey(id))
    if (!rec) throw new ApiError(404, 'NOT_FOUND', 'Unknown checkout request')
    if (rec.status === 'pending') {
      const hint = await store.get<CallbackHint>(hintKey(id))
      const last = rec.queriedAt ?? 0
      // Query right after a callback arrives; otherwise at most every 10 s (the callback cannot reach localhost).
      if ((hint && hint.at > last) || Date.now() - Math.max(rec.createdAt, last) > QUERY_EVERY_MS) {
        rec.queriedAt = Date.now()
        await store.set(recKey(id), rec, RECORD_TTL)
        await queryDaraja(id, rec, hint)
      }
    }
    const base = { mock: false, sale: rec.sale, buyer: rec.buyer, amountKes: rec.amountKes, startedAt: rec.createdAt }
    if (rec.status === 'paid' && rec.receipt) return { status: 'paid', ...base, receipt: rec.receipt, attestation: await paidAttestation(rec, rec.receipt) }
    return { status: rec.status, ...base, reason: rec.reason }
  },
}
