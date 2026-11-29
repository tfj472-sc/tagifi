/**
 * M-Pesa, as the handlers and tests use it. The parts live in ./mpesa/:
 * - checkout.ts: startStk / checkStatus (all Halisi checks, then one provider) and verifyBuyTap
 * - provider.ts: the PaymentProvider interface; mock.ts (simulator) and daraja.ts (Safaricom Daraja) implement it
 * - oracle.ts: the payment oracle's signed attestation
 * - phone.ts: Kenyan phone number normalisation
 * The tap-to-pay window rules (when an STK push may start, the grace re-tap) are in ./sale-window.ts.
 */
export { checkStatus, startStk, STK_TAP_MAX_AGE_SLOTS, verifyBuyTap } from './mpesa/checkout.js'
export { checkCallbackSecret, handleCallback, stkPushBody, timestamp, type MpesaRecord } from './mpesa/daraja.js'
export { MOCK_DELAY_MS } from './mpesa/mock.js'
export { normalizePhone } from './mpesa/phone.js'
export type { MpesaStatus } from './mpesa/provider.js'
