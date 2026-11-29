import { useCallback, useEffect, useReducer } from 'react'
import { apiMpesaStatus, apiMpesaStk } from '../lib/api'
import type { Attestation } from '../lib/api'
import { ApiError } from '../lib/errors'
import { MPESA_LOST_CODES, MPESA_POLL_MS, mpesaActive, mpesaInit, mpesaReducer } from '../lib/mpesaCheckout'

/**
 * One M-Pesa payment from the buyer's page: `start` sends the STK push (the API needs the buyer's fresh Buy tap), then
 * the status is polled until it is paid or failed. Errors from `start` propagate (the caller shows them).
 * `resumeId`: a checkout already started for this sale (an order knows it), waited for from the first render.
 */
export function useMpesaCheckout(resumeId?: string) {
  const [state, dispatch] = useReducer(mpesaReducer, resumeId, mpesaInit)

  const waitingId = state.phase === 'waiting' ? state.id : null
  useEffect(() => {
    if (!waitingId) return
    const timer = window.setInterval(async () => {
      try {
        dispatch({ type: 'status', id: waitingId, status: await apiMpesaStatus(waitingId) })
      } catch (e) {
        // an unknown checkout ends the wait, and so does M-Pesa being turned off on the server (503 MPESA_DISABLED);
        // anything else (network, server): keep polling
        if (e instanceof ApiError && (MPESA_LOST_CODES.includes(e.code) || e.code === 'MPESA_DISABLED')) dispatch({ type: 'lost', id: waitingId })
      }
    }, MPESA_POLL_MS)
    return () => window.clearInterval(timer)
  }, [waitingId])

  const start = useCallback(async (req: { sale: string; buyer: string; phone: string; amountKes: number; tap: Attestation }) => {
    const r = await apiMpesaStk(req)
    dispatch({ type: 'started', id: r.checkoutRequestId })
  }, [])

  return { state, active: mpesaActive(state), start }
}
