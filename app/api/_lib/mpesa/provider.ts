import type { MpesaStatusResponse, StkResponse } from '../../../shared/api-contract.js'

/** What GET /api/mpesa/status returns (besides ok): the contract's MpesaStatusResponse. */
export type MpesaStatus = MpesaStatusResponse

/** A payment the checkout has already checked (buyer's Buy tap, listing, window, price, phone format). */
export interface PaymentRequest {
  sale: string
  buyer: string
  phone: string // normalized, 2547XXXXXXXX
  amountKes: number
}

/**
 * One way of taking an M-Pesa payment. The checkout (checkout.ts) does every Halisi check first and then hands the
 * request to exactly one provider: the mock (simulator) or Daraja. A provider only talks to its payment system and
 * keeps whatever it needs to answer `status` for the ids it issued.
 */
export interface PaymentProvider {
  /** Ask the customer's phone for the payment. */
  start(req: PaymentRequest): Promise<StkResponse>
  /** The payment's state; once paid it carries the oracle's payment attestation. */
  status(id: string): Promise<MpesaStatus>
}
