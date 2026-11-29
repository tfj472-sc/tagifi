import { useEffect, useState } from 'react'
import { apiHealth } from '../lib/api'
import type { Health } from '../lib/api'

// One /api/health request shared by every component mounted at the same time (the buy box, the price on each card),
// and its answer kept for the next mount.
let last: Health | null = null
let inflight: Promise<Health> | null = null
const fetchHealth = (): Promise<Health> => {
  if (!inflight)
    inflight = apiHealth()
      .then((h) => {
        last = h
        return h
      })
      .finally(() => {
        inflight = null
      })
  return inflight
}

/** The health answer already read, else one request (shared); null if it fails. For code outside a render (useFeeGuard). */
export const loadHealth = (): Promise<Health | null> => (last ? Promise.resolve(last) : fetchHealth().catch(() => null))

/** GET /api/health once per mount (mode, attestation keys, problems); null until it answers or if it fails. */
export function useHealth(): Health | null {
  const [health, setHealth] = useState<Health | null>(last)
  useEffect(() => {
    let alive = true
    fetchHealth().then((h) => alive && setHealth(h), () => {})
    return () => {
      alive = false
    }
  }, [])
  return health
}

/**
 * M-Pesa is on for this server (PAYMENTS_MPESA=1: /api/health mode.mpesa 'mock' or 'sandbox'). Off by default and
 * while health is unknown: payments are then wallet to wallet only (USDC), so the UI shows no M-Pesa at all.
 */
export const mpesaEnabled = (h: Health | null | undefined): boolean => !!h && h.mode.mpesa !== 'off'

/** useHealth() reduced to "is M-Pesa on" (see mpesaEnabled). */
export function useMpesaEnabled(): boolean {
  return mpesaEnabled(useHealth())
}
