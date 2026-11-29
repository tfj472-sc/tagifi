import { PublicKey } from '@solana/web3.js'
import type { StkResponse } from '../../../shared/api-contract.js'
import nacl from 'tweetnacl'
import { ACTIONS, parseTapMessage, pubkeyBytes, type SignedAttestation } from '../attestation.js'
import { currentSlot, salePda } from '../chain.js'
import { mpesaConfig } from '../config.js'
import { loadKey } from '../keys.js'
import { assertStkAllowed, recordMpesaStart } from '../sale-window.js'
import { ApiError } from '../util.js'
import { darajaProvider } from './daraja.js'
import { isMockId, mockProvider } from './mock.js'
import { normalizePhone } from './phone.js'
import type { MpesaStatus, PaymentProvider } from './provider.js'

/** Same default as the program's max_attestation_age_slots (~6 min). */
export const STK_TAP_MAX_AGE_SLOTS = 900

/** The provider this server takes payments with: Daraja when its keys are set, else the mock (simulator only). */
const provider = (): PaymentProvider => (mpesaConfig().live ? darajaProvider : mockProvider)

/**
 * An STK push needs a fresh Buy tap attestation (from /api/tap) by this buyer for this sale's item: only someone
 * holding the item can make the server send a payment prompt to a phone.
 */
export async function verifyBuyTap(tap: unknown, sale: string, buyer: string): Promise<void> {
  const t = tap as Partial<SignedAttestation> | undefined
  if (!t || typeof t.message !== 'string' || typeof t.signature !== 'string')
    throw new ApiError(400, 'NEED_TAP', 'Tap the item first: an M-Pesa request needs a fresh Buy tap by this wallet')
  const m = Buffer.from(t.message, 'base64')
  const sig = Buffer.from(t.signature, 'base64')
  const bad = () => new ApiError(403, 'BAD_TAP', 'The tap proof does not match this sale or wallet. Tap the chip again.')
  const f = parseTapMessage(m)
  if (!f || sig.length !== 64) throw bad()
  if (!nacl.sign.detached.verify(m, sig, loadKey('tapVerifier').publicKey)) throw bad()
  if (f.action !== ACTIONS.Buy || !f.actor.equals(pubkeyBytes(buyer, 'buyer'))) throw bad()
  if (!salePda(new PublicKey(f.item)).equals(new PublicKey(sale))) throw bad()
  const age = (await currentSlot()) - Number(f.slot)
  if (age < 0 || age > STK_TAP_MAX_AGE_SLOTS) throw new ApiError(409, 'TAP_EXPIRED', 'Your tap is too old. Tap the chip again.')
}

/**
 * POST /api/mpesa/stk. Every Halisi check first (inputs, the buyer's fresh Buy tap, the listing's reserved buyer,
 * window and KES price), then the payment prompt through the configured provider, then the record that lets this buyer re-tap
 * during the M-Pesa grace (sale-window.ts).
 */
export async function startStk(input: { sale: string; buyer: string; phone: string; amountKes: number; tap?: unknown }): Promise<StkResponse> {
  const { sale, buyer, amountKes } = input
  pubkeyBytes(sale, 'sale')
  pubkeyBytes(buyer, 'buyer')
  if (!Number.isInteger(amountKes) || amountKes < 1) throw new ApiError(400, 'BAD_AMOUNT', 'amountKes must be a positive integer')
  const phone = normalizePhone(input.phone)
  await verifyBuyTap(input.tap, sale, buyer)
  const listing = await assertStkAllowed(new PublicKey(sale), amountKes, buyer) // null offline: the program still checks
  const started = await provider().start({ sale, buyer, phone, amountKes })
  await recordMpesaStart(sale, buyer, listing)
  return started
}

/** GET /api/mpesa/status. Mock ids are recognisable (and refused unless the mock is allowed); others are Daraja's. */
export async function checkStatus(id: string): Promise<MpesaStatus> {
  if (isMockId(id)) return mockProvider.status(id)
  if (!mpesaConfig().live) throw new ApiError(404, 'NOT_FOUND', 'Unknown checkout request')
  return darajaProvider.status(id)
}
