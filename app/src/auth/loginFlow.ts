/**
 * The parts of the login flow that must survive a page reload: Privy's Google login leaves the page for Google and
 * comes back to the same address, so a wish kept in a module variable is lost on the way. Plain functions over a
 * Storage, so the tests run them without a browser (test/auth-gate.test.ts); auth/session.ts wires them up.
 */

/** Privy's return from Google's sign-in page: the page loads again with these in the query (before the #/ route). */
export const isOAuthReturn = (search: string): boolean => /[?&]privy_oauth_code=/.test(search) && /[?&]privy_oauth_state=/.test(search)

/** sessionStorage key: a login was asked for with onboarding (the sign-up screen, the header), and when. */
export const ONBOARD_KEY = 'halisi:onboard'
/** A wish older than this is ignored (the login was abandoned, or the Google round trip never came back). */
export const ONBOARD_TTL_MS = 15 * 60_000

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Keep (or drop) the wish to onboard after the login that is about to open. */
export function saveOnboardWish(store: Store, on: boolean, now: number): void {
  if (on) store.setItem(ONBOARD_KEY, String(now))
  else store.removeItem(ONBOARD_KEY)
}

/** Whether a recent login asked for onboarding; read once (the wish is removed). */
export function takeOnboardWish(store: Store, now: number): boolean {
  const at = Number(store.getItem(ONBOARD_KEY))
  store.removeItem(ONBOARD_KEY)
  return Number.isFinite(at) && at > 0 && now - at >= 0 && now - at < ONBOARD_TTL_MS
}

/**
 * Whether the user Privy now reports has just logged in (rather than a session restored on page load).
 * - prev null: Privy said "nobody" earlier in this tab, so this is a login here (email, wallet, the code screen).
 * - prev undefined: the first answer since the page loaded. Normally a restored session; but on the return from
 *   Google (the page reloaded) Privy only becomes ready once that login is done, so it is a login too.
 */
export const isFreshLogin = (prev: string | null | undefined, oauthReturn: boolean): boolean => prev === null || (prev === undefined && oauthReturn)

/**
 * The `next=` of the onboarding redirect (#/account?next=...): the route the user was on, to go back to after the
 * profile. Left out for the chip tap (#/t: the link is spent once checked) and the courier's link (its token must not
 * travel into another address), and for the profile page itself.
 */
export function onboardQuery(hash: string): string | undefined {
  const back = hash.replace(/^#\/?/, '')
  const path = back.split('?')[0]
  if (!back || path === 't' || path === 'courier' || path === 'account') return undefined
  return `next=${encodeURIComponent(back)}`
}
