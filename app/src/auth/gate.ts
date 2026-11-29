import type { Route } from '../hooks/useRoute'
import type { Session } from './session'
import { isOAuthReturn } from './loginFlow'

/**
 * The routes anyone can open without a TagiFi account: the sign-up screen never stands in front of them.
 * - 't': the chip tap landing (/t?picc=..&cmac=.. is folded into #/t?.. by main.tsx). Whoever taps a chip must see at
 *   once whether the item is genuine or reported stolen; the page itself asks to log in before paying.
 * - 'courier': the courier's link (#/courier?t=<token>). Couriers have no account: the token is their access.
 * - 'u': a wallet's public profile (#/u?w=<wallet>), read from the chain only: a buyer can see who a seller is (their
 *   shop, what they list and have sold) before signing up. Its item cards still lead to gated item pages.
 */
export const PUBLIC_ROUTES: readonly Route[] = ['t', 'courier', 'u']

export const isPublicRoute = (route: Route): boolean => PUBLIC_ROUTES.includes(route)

/** The id of the main region of every screen (the sign-up screen, the splash, the app): focus moves there on a swap. */
export const MAIN_ID = 'tagifi-main'

/** What App shows: the normal app, a neutral splash while a session may be coming back, or the sign-up / log-in screen. */
export type AppView = 'app' | 'splash' | 'gate'

export type GateSession = Pick<Session, 'enabled' | 'ready' | 'authenticated' | 'failed' | 'timedOut' | 'restoring'>

/** The wallet-adapter wallet: one used directly (Phantom, Solflare, ...) signs the visitor in as well. */
export interface GateWallet {
  connected: boolean
  connecting: boolean
}
export const NO_WALLET: GateWallet = { connected: false, connecting: false }

/**
 * Whether the whole app is open to the visitor, not only PUBLIC_ROUTES.
 * - Without accounts (no VITE_PRIVY_APP_ID) nothing is gated, as before.
 * - Logged in with Privy, or a wallet connected directly: before accounts existed a wallet was the sign-in, and the
 *   app still offers it ("Use a wallet directly", "Use a wallet instead" on the chip page).
 * - Privy failed or was too slow (PRIVY_READY_TIMEOUT_MS): nobody is locked out.
 */
export const appOpen = (s: GateSession, w: GateWallet = NO_WALLET): boolean =>
  !s.enabled || s.failed || s.timedOut || s.authenticated || w.connected

/**
 * The screen for a visitor on a route. The sign-up screen when the app is not open to them, except on PUBLIC_ROUTES;
 * the hash is left alone, so after the login they are on the route they asked for. While a session may be coming
 * back (`restoring`: a login left in this browser, the return from Google, a remembered wallet) and Privy or that
 * wallet has not answered yet: the splash, so a logged-in visitor does not see the sign-up screen flash. A visitor
 * with nothing to restore gets the sign-up screen at once, without waiting for Privy's code.
 */
export function appView(s: GateSession, route: Route, w: GateWallet = NO_WALLET): AppView {
  if (appOpen(s, w) || isPublicRoute(route)) return 'app'
  return s.restoring && (!s.ready || w.connecting) ? 'splash' : 'gate'
}

/** Whether the sign-up screen stands in front of `route`. */
export const shouldGate = (s: GateSession, route: Route, w: GateWallet = NO_WALLET): boolean => appView(s, route, w) === 'gate'

/** localStorage key TagiFi sets while someone is logged in (PrivySessionSync), a hint for the next visit. */
export const SIGNED_IN_KEY = 'halisi:signed-in'

/** Privy's own session tokens in localStorage (privy:token, privy:refresh_token, or with an app prefix). */
const PRIVY_TOKEN_KEY = /^privy:(?:[^:]+:)?(?:token|refresh_token)$/

/**
 * Whether this page load may bring a session back, read once at load (auth/session.ts): TagiFi's signed-in mark,
 * Privy's tokens (sessions from before the mark existed), the return from Google's sign-in, or a wallet the
 * wallet adapter remembers and auto-connects (`walletName`, other than the TagiFi account, which needs Privy).
 */
export function mayRestoreSession(x: { storageKeys: readonly string[]; walletName: string | null; search: string; bridgeName: string }): boolean {
  if (isOAuthReturn(x.search)) return true
  if (x.storageKeys.includes(SIGNED_IN_KEY) || x.storageKeys.some((k) => PRIVY_TOKEN_KEY.test(k))) return true
  return !!x.walletName && x.walletName !== x.bridgeName
}

/** The sign-up screen's line about the link the visitor followed (null for the start page). */
export function gateReason(route: Route, itemName?: string | null): string | null {
  switch (route) {
    case 'item':
    case 'short':
      return itemName ? `Sign up or log in to see ${itemName}.` : 'Sign up or log in to see the item you were sent.'
    case 'sell':
      return 'Sign up or log in to sell your item.'
    case 'buy':
      return 'Sign up or log in to continue buying.'
    case 'shop':
      return 'Sign up or log in to browse the marketplace.'
    case 'items':
      return 'Log in to see your items.'
    case 'order':
    case 'orders':
      return 'Log in to see your orders.'
    case 'account':
      return 'Log in to see your profile.'
    case 'biz':
    case 'admin':
      return 'Log in to open the business dashboard.'
    default:
      return null
  }
}
