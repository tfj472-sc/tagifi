import { apiMpesaStatus } from './api'
import type { Attestation, MpesaStatus } from './api'

/**
 * The buyer's side of one M-Pesa payment, as a pure state machine (tested in test/api.test.ts):
 * idle -> waiting (STK push sent) -> paid (receipt + the oracle's payment attestation) or failed (reason).
 * From failed the buyer can start again. hooks/useMpesaCheckout.ts drives it (STK push, status polling).
 */
export type MpesaPhase =
  | { phase: 'idle' }
  | { phase: 'waiting'; id: string }
  | { phase: 'paid'; id: string; receipt: string; att: Attestation }
  | { phase: 'failed'; reason: string }

export type MpesaPaid = Extract<MpesaPhase, { phase: 'paid' }>

export type MpesaEvent =
  /** The API accepted the STK push. */
  | { type: 'started'; id: string }
  /** A status poll for checkout `id` answered. */
  | { type: 'status'; id: string; status: MpesaStatus }
  /** The API does not know checkout `id` (expired or invalid): nothing to wait for. */
  | { type: 'lost'; id: string }

export const MPESA_IDLE: MpesaPhase = { phase: 'idle' }

/**
 * The first state: waiting for `resumeId` when the page already knows of a payment for this sale (an order's attached
 * checkout, after a reload or a remount), so the status poll and the automatic complete_mpesa_sale pick it up again.
 */
export const mpesaInit = (resumeId?: string | null): MpesaPhase => (resumeId ? { phase: 'waiting', id: resumeId } : MPESA_IDLE)

/** API error codes for a checkout id the server does not know (any other error: keep polling). */
export const MPESA_LOST_CODES: readonly string[] = ['NOT_FOUND', 'BAD_ID']

/** How often the buyer's page asks GET /api/mpesa/status while waiting. */
export const MPESA_POLL_MS = 2000

export function mpesaReducer(s: MpesaPhase, e: MpesaEvent): MpesaPhase {
  if (e.type === 'started') return { phase: 'waiting', id: e.id }
  // only the checkout being waited for moves the state (a late answer for an earlier one is ignored)
  if (s.phase !== 'waiting' || s.id !== e.id) return s
  if (e.type === 'lost') return MPESA_IDLE
  const r = e.status
  if (r.status === 'paid' && r.attestation && r.receipt) return { phase: 'paid', id: e.id, receipt: r.receipt, att: r.attestation }
  if (r.status === 'failed') return { phase: 'failed', reason: r.reason ?? 'Payment was not completed' }
  return s // still pending (or paid without the attestation yet)
}

/** A payment is under way or done: the phone number is locked and the buyer may finish after the window closes. */
export const mpesaActive = (s: MpesaPhase): boolean => s.phase === 'waiting' || s.phase === 'paid'

/** Whether the buyer can (re)start a payment. */
export const mpesaCanStart = (s: MpesaPhase): boolean => s.phase === 'idle' || s.phase === 'failed'

/**
 * The payment attestation carries a slot and expires like a tap: fetch a freshly signed one right before sending
 * complete_mpesa_sale, else use the one already held.
 */
export async function freshPaymentAttestation(id: string, fallback: Attestation): Promise<Attestation> {
  const s = await apiMpesaStatus(id).catch(() => null)
  return s?.status === 'paid' && s.attestation ? s.attestation : fallback
}
