import { useSyncExternalStore } from 'react'
import type { Account } from '../../shared/api-contract'
import { SIGNED_IN_KEY, mayRestoreSession } from './gate'
import { isOAuthReturn, saveOnboardWish, takeOnboardWish } from './loginFlow'
import { PRIVY_BRIDGE_NAME } from './PrivyBridgeAdapter'
import { privyEnabled } from './privyConfig'

/**
 * The signed-in state every page can read without loading Privy's code. Privy itself is a lazy chunk in the header
 * (AccountButton -> PrivyAccount), which is mounted on every screen, the sign-up screen included (not on a page load
 * of the courier's link, which needs no account); its
 * PrivySessionSync publishes the login state and the TagiFi profile here, and registers the function that opens
 * Privy's login. A page calls openAuth('signup') / openAuth('login'); a request made before the chunk has loaded
 * waits for it. App decides from this state (and the wallet adapter's) whether to show the sign-up screen
 * (auth/gate.ts).
 */
export type AuthIntent = 'login' | 'signup'

export interface Session {
  /** Accounts are on (VITE_PRIVY_APP_ID set at build time). */
  enabled: boolean
  /** Privy has loaded and knows whether someone is logged in. */
  ready: boolean
  authenticated: boolean
  /** Privy user id (did:privy:...). */
  userId: string | null
  /** Email or Google name, for greetings and defaults. */
  label: string | null
  /** Wording of the login modal: 'signup' shows the sign-up copy. */
  intent: AuthIntent
  /** The TagiFi profile (/api/account): undefined while loading or logged out, null when there is none yet. */
  account: Account | null | undefined
  /** Why the profile could not be read (the API is down, accounts are off on the server). */
  accountError: string | null
  /** Privy's code could not load or crashed (AccountButton's PrivyFallback): the header shows the plain wallet button, nothing is gated. */
  failed: boolean
  /**
   * Privy was still not ready PRIVY_READY_TIMEOUT_MS after the page loaded: the app stopped waiting and opened without
   * the sign-up screen, with the plain wallet button in the header until Privy answers. Cleared by a logout, which
   * returns to the sign-up screen.
   */
  timedOut: boolean
  /**
   * This page load may bring a session back (auth/gate.ts mayRestoreSession: a login left in this browser, the return
   * from Google, a remembered wallet): App shows the splash, not the sign-up screen, until Privy and the wallet have
   * answered. Read once at load; App clears it when they have.
   */
  restoring: boolean
  /** A login was asked for (openAuth) and waits for Privy to be ready: the buttons show that they are working. */
  waiting: boolean
}

/** How long the app waits for Privy before it opens anyway (slow network, Privy unreachable). */
export const PRIVY_READY_TIMEOUT_MS = 10_000

/** Never throws: storage can be blocked (private windows, site data off). */
function storage(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage
  } catch {
    return null
  }
}

function readRestoreHint(): boolean {
  if (!privyEnabled) return false
  try {
    const ls = storage('local')
    if (!ls) return true // no storage to read: wait for Privy, as before
    const keys: string[] = []
    for (let i = 0; i < ls.length; i++) keys.push(ls.key(i) ?? '')
    let walletName: unknown = null
    try {
      walletName = JSON.parse(ls.getItem('walletName') ?? 'null') // wallet-adapter's remembered wallet (JSON)
    } catch {
      walletName = null
    }
    return mayRestoreSession({ storageKeys: keys, walletName: typeof walletName === 'string' ? walletName : null, search: window.location.search, bridgeName: PRIVY_BRIDGE_NAME })
  } catch {
    return true
  }
}

/** Remember for the next visit whether someone is logged in (the splash or the sign-up screen first). */
export function rememberSignedIn(on: boolean): void {
  try {
    const ls = storage('local')
    if (on) ls?.setItem(SIGNED_IN_KEY, '1')
    else ls?.removeItem(SIGNED_IN_KEY)
  } catch {
    // storage full or blocked: only the hint is lost
  }
}

let privyMountedFlag = false
/** Called by AccountButton when it mounts: Privy is loading in this tab, and App keeps it mounted from then on. */
export const notePrivyMounted = (): void => {
  privyMountedFlag = true
}
/** Whether the header's account control (and Privy in it) has been mounted in this tab. */
export const privyMounted = (): boolean => privyMountedFlag

// Privy's Google login reloads the page: whether this load is its return, read before Privy cleans the address bar
/** This page load is the return from Google's sign-in (for the wallet bridge: that login makes the account active). */
export const oauthReturnLoad: boolean = typeof window !== 'undefined' && isOAuthReturn(window.location.search)
let oauthReturn = oauthReturnLoad

/** Whether this page load is the return from Google's sign-in (read once, by PrivySessionSync). */
export function takeOAuthReturn(): boolean {
  const v = oauthReturn
  oauthReturn = false
  return v
}

let state: Session = {
  enabled: privyEnabled,
  ready: false,
  authenticated: false,
  userId: null,
  label: null,
  intent: 'login',
  account: undefined,
  accountError: null,
  failed: false,
  timedOut: false,
  restoring: readRestoreHint(),
  waiting: false,
}
const subs = new Set<() => void>()

const subscribe = (cb: () => void) => {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

export const getSession = (): Session => state

/** Merge `p` into the session and re-render every reader. */
export function patchSession(p: Partial<Session>): void {
  state = { ...state, ...p }
  subs.forEach((f) => f())
}

/** The current session; re-renders the caller when it changes. */
export function useSession(): Session {
  return useSyncExternalStore(subscribe, getSession, getSession)
}

// ---- opening the login ----

/**
 * Which login button is waiting for Privy (openAuth asked before Privy was ready): it shows a spinner, so a press is
 * never met with nothing. Null when nothing waits, or once Privy is ready (the login then opens at once).
 */
export function useAuthWaiting(): AuthIntent | null {
  const { waiting, ready, intent } = useSession()
  return waiting && !ready ? intent : null
}

type Opener = (intent: AuthIntent) => void
let opener: Opener | null = null
let pending: AuthIntent | null = null
let onboard = false // the same wish as in sessionStorage (auth/loginFlow.ts), for when storage is blocked

/** Called by the Privy chunk once it can open the login (null when it unmounts). */
export function registerAuthOpener(fn: Opener | null): void {
  opener = fn
  if (fn && pending) {
    const p = pending
    pending = null
    fn(p)
  }
}

/**
 * Open Privy's login ('signup' changes its wording). `onboard`: after a first login, go to the profile page
 * (#/account) when the user has no profile yet; the wish is kept in sessionStorage, so it outlasts Google's sign-in,
 * which leaves the page and loads it again. Pages in the middle of a purchase leave it off so the buyer stays where
 * they are. Until Privy is ready the session's `waiting` is on, so the buttons can show that they are working.
 */
export function openAuth(intent: AuthIntent = 'login', opts: { onboard?: boolean } = {}): void {
  onboard = opts.onboard ?? false
  try {
    const ss = storage('session')
    if (ss) saveOnboardWish(ss, onboard, Date.now())
  } catch {
    // blocked storage: the in-memory wish still covers the logins that do not reload the page
  }
  patchSession({ intent, waiting: true })
  if (opener) opener(intent)
  else pending = intent
}

/** Whether the login that just finished asked for onboarding (read once). */
export function takeOnboard(): boolean {
  let v = onboard
  onboard = false
  try {
    const ss = storage('session')
    if (ss && takeOnboardWish(ss, Date.now())) v = true
  } catch {
    // blocked storage: the in-memory wish only
  }
  return v
}

// ---- the profile ----

let reloader: (() => Promise<Account | null | undefined>) | null = null

/** Called by the Privy chunk: how to re-read the profile. */
export function registerAccountReloader(fn: (() => Promise<Account | null | undefined>) | null): void {
  reloader = fn
}

/** Re-read the profile from the API: the profile, null when there is none, undefined when it could not be read. */
export const reloadAccount = (): Promise<Account | null | undefined> => (reloader ? reloader() : Promise.resolve(undefined))

/** Put a profile the API just returned into the session. */
export const setAccount = (account: Account | null): void => patchSession({ account, accountError: null })

/** The local form of a Kenyan E.164 number: +254712345678 -> 0712345678 (what people type for M-Pesa). */
export const localPhone = (e164: string | undefined | null): string => (e164 ? e164.replace(/^\+254/, '0') : '')
