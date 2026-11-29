import type { MpesaStatusResponse, Ok, PayoutResponse, StkResponse } from '../shared/api-contract.js'
import { requireAdmin } from './_lib/auth.js'
import { mpesaConfig, requireMpesa } from './_lib/config.js'
import { opRoute, queryParam, readJson, str, type OpDef } from './_lib/http.js'
import { handlePayoutResult, payoutKey } from './_lib/integrations/payments/payout.js'
import { payoutProvider } from './_lib/integrations/registry.js'
import { secretMatches } from './_lib/integrations/webhook.js'
import { checkCallbackSecret, checkStatus, handleCallback, startStk } from './_lib/mpesa.js'
import { accountByWallet } from './_lib/account.js'
import { attachCheckout, loadOrder, mpesaConfirmed, payoutFor } from './_lib/orders.js'
import { getStore } from './_lib/store.js'
import { ApiError } from './_lib/util.js'

/** Every operation of this function answers 503 MPESA_DISABLED while M-Pesa is off (before it reads the body). */
const gated = (ops: Record<string, OpDef>): Record<string, OpDef> =>
  Object.fromEntries(
    Object.entries(ops).map(([name, op]) => [
      name,
      {
        ...op,
        run: (req, res) => {
          requireMpesa()
          return op.run(req, res)
        },
      } satisfies OpDef,
    ]),
  )

/**
 * M-Pesa, one function: POST ?op=stk, GET ?op=status&id=, POST ?op=callback&s= (Daraja STK result, a hint only),
 * POST ?op=payout (admin: pay the seller of an order by B2C, when PAYOUT_PROVIDER is set), POST ?op=payout-result&s=
 * (Daraja B2C result). /api/mpesa/stk, /status, /callback and /api/pay/stk-result are rewrites to these.
 * Off unless PAYMENTS_MPESA=1 (every op answers 503 MPESA_DISABLED): payments are wallet to wallet by default. The code
 * stays so M-Pesa can come back, e.g. through an M-Pesa-to-USDC on-ramp partner.
 */
export default opRoute('mpesa', gated({
  stk: {
    methods: ['POST'],
    limit: { bucket: 'mpesa-stk', max: 5, windowSec: 600 },
    async run(req) {
      const b = await readJson(req)
      const sale = str(b.sale)
      const buyer = str(b.buyer)
      // Typed reads: the app sends phone as a string and amountKes as a number. Anything else is refused rather
      // than coerced (String()/Number() on nested arrays would walk them).
      const phone = typeof b.phone === 'number' && Number.isSafeInteger(b.phone) ? String(b.phone) : str(b.phone)
      const amountKes = typeof b.amountKes === 'number' ? b.amountKes : NaN
      if (!sale || !buyer || !phone) throw new ApiError(400, 'BAD_REQUEST', 'sale, buyer, phone, amountKes and tap are required')
      const r = await startStk({ sale, buyer, phone, amountKes, tap: b.tap })
      // a marketplace order for this sale turns PAID as soon as this checkout is confirmed
      await attachCheckout(sale, buyer, r.checkoutRequestId).catch(() => undefined)
      return { ok: true, ...r } satisfies Ok<StkResponse>
    },
  },
  status: {
    methods: ['GET'],
    limit: { bucket: 'mpesa-status', max: 120, windowSec: 60 },
    async run(req) {
      const id = queryParam(req, 'id')
      if (!id || id.length > 512) throw new ApiError(400, 'NO_ID', 'id required')
      return { ok: true, ...(await checkStatus(id)) } satisfies Ok<MpesaStatusResponse>
    },
  },
  // Daraja expects { ResultCode: 0, ResultDesc: "Accepted" } as the acknowledgement. The callback is only a hint:
  // a payment counts once Daraja's STK query confirms it (see checkStatus).
  callback: {
    methods: ['POST'],
    async run(req) {
      checkCallbackSecret(queryParam(req, 's'))
      await handleCallback(await readJson(req))
      return { ResultCode: 0, ResultDesc: 'Accepted' }
    },
  },
  payout: {
    methods: ['POST'],
    limit: { bucket: 'mpesa-payout', max: 20, windowSec: 600 },
    async run(req) {
      const b = await readJson(req)
      const orderId = str(b.orderId) ?? ''
      await requireAdmin('payout', b.admin, orderId)
      if (!payoutProvider()) throw new ApiError(503, 'PAYOUT_DISABLED', 'Seller payouts are off on this server (PAYOUT_PROVIDER)')
      const o = await loadOrder(orderId)
      // a confirmed M-Pesa payment only (status paid with a receipt): TagiFi received the KES it pays out
      if (!mpesaConfirmed(o) || !['completed', 'delivered'].includes(o.state))
        throw new ApiError(409, 'ORDER_STATE', 'Only a completed order paid with M-Pesa is paid out')
      const prev = await getStore().get<PayoutResponse['payout']>(payoutKey(o.id))
      if (prev && prev.status !== 'failed' && prev.status !== 'no_phone') return { ok: true, payout: prev } satisfies Ok<PayoutResponse>
      const rec = await payoutFor(o, await accountByWallet(o.seller))
      if (!rec) throw new ApiError(502, 'PAYOUT_ERROR', 'The payout could not be sent')
      return { ok: true, payout: rec } satisfies Ok<PayoutResponse>
    },
  },
  'payout-result': {
    methods: ['POST'],
    async run(req) {
      const secret = mpesaConfig().callbackSecret
      if (!secret) throw new ApiError(503, 'MISCONFIGURED', 'Server is not configured: MPESA_CALLBACK_SECRET is required')
      if (!secretMatches(queryParam(req, 's'), secret)) throw new ApiError(403, 'FORBIDDEN', 'Bad callback secret')
      await handlePayoutResult(await readJson(req))
      return { ResultCode: 0, ResultDesc: 'Accepted' }
    },
  },
}))
