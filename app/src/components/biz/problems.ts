import { privyEnabled } from '../../auth/privyConfig'
import { ApiError, friendlyError } from '../../lib/errors'

export type ProblemKind = 'login' | 'off' | 'error'

/**
 * What to tell the user when a signed-in call (/api/biz, /api/orders, /api/account) fails: log in (no or expired Privy
 * session), the feature is off on this server, or another error with the API's own words.
 */
export function apiProblem(e: unknown, feature = 'this'): { kind: ProblemKind; text: string } {
  if (e instanceof ApiError) {
    if (e.code === 'AUTH_REQUIRED')
      return {
        kind: 'login',
        text: privyEnabled
          ? 'Log in with your TagiFi account (top right) to continue.'
          : 'Accounts are not set up in this build of the app (no Privy app id), so you cannot sign in here.',
      }
    if (e.code === 'BAD_TOKEN') return { kind: 'login', text: 'Your login has expired. Log out and log in again (top right).' }
    if (e.code === 'AUTH_DISABLED') return { kind: 'off', text: `Accounts are switched off on this server, so ${feature} is not available.` }
    if (e.code === 'KYB_DISABLED') return { kind: 'off', text: 'Business verification (KYB) is not configured on this server yet.' }
    if (e.code === 'DELIVERY_DISABLED') return { kind: 'off', text: 'Deliveries are not configured on this server.' }
  }
  return { kind: 'error', text: bizError(e) }
}

/**
 * friendlyError for the business pages. A wallet that never held SOL (the simulation's AccountNotFound) is topped up
 * before every transaction (lib/feeGuard.ts); when that is not possible, friendlyError says what to do.
 */
export function bizError(e: unknown): string {
  return friendlyError(e)
}

/** Plain words for an order state, for the seller. */
export const ORDER_STATE_TEXT: Record<string, { label: string; color: 'default' | 'info' | 'warning' | 'success' | 'error' | 'secondary' }> = {
  created: { label: 'New order: tap the chip to arm it', color: 'warning' },
  armed: { label: 'Armed: book a courier', color: 'info' },
  courier_booked: { label: 'Courier booked', color: 'info' },
  picked_up: { label: 'On the way', color: 'info' },
  at_door: { label: 'At the door: waiting for payment', color: 'warning' },
  paid: { label: 'PAID - hand over', color: 'success' },
  completed: { label: 'Ownership moved', color: 'success' },
  delivered: { label: 'Delivered', color: 'success' },
  cancelled: { label: 'Cancelled', color: 'default' },
  returned: { label: 'Returned unpaid', color: 'error' },
}

export const ACTIVE_ORDER_STATES: readonly string[] = ['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed']
