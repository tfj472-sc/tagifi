import { buildPayMessage, pubkeyBytes, sign, type SignedAttestation } from '../attestation.js'
import { currentSlot } from '../chain.js'
import { sha256 } from '../util.js'

/**
 * The payment oracle's signed statement that `rec.buyer` paid `rec.amountKes` for `rec.sale`, with the receipt's
 * hash (complete_mpesa_sale creates ReceiptUsed for it, so each receipt is used once). Signed fresh on every call:
 * the attestation carries the current slot and expires like a tap.
 */
export async function paidAttestation(rec: { sale: string; buyer: string; amountKes: number }, receipt: string): Promise<SignedAttestation> {
  const msg = buildPayMessage({
    sale: pubkeyBytes(rec.sale),
    amountKes: rec.amountKes,
    receiptHash: sha256(Buffer.from(receipt, 'utf8')),
    buyer: pubkeyBytes(rec.buyer),
    slot: await currentSlot(),
  })
  return sign('paymentOracle', msg)
}
