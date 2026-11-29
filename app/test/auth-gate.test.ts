import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// The sign-up screen in front of the app (src/auth/gate.ts), the login flow across Google's page reload
// (src/auth/loginFlow.ts) and the header's wallet and account menu. The client modules are loaded untyped: the API
// tsconfig has node types only (same as privy-bridge.test.ts). gate.ts and loginFlow.ts need no Vite; the UI wiring
// is checked on the source.
type View = 'app' | 'splash' | 'gate'
interface GateSession {
  enabled: boolean
  ready: boolean
  authenticated: boolean
  failed: boolean
  timedOut: boolean
  restoring: boolean
}
interface Wallet {
  connected: boolean
  connecting: boolean
}
interface Store {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
}
const gateModule: string = '../src/auth/gate.ts'
const flowModule: string = '../src/auth/loginFlow.ts'
const routeModule: string = '../src/hooks/useRoute.ts'
const { appView, appOpen, shouldGate, isPublicRoute, PUBLIC_ROUTES, mayRestoreSession, gateReason, SIGNED_IN_KEY } = (await import(gateModule)) as {
  appView: (s: GateSession, route: string, w?: Wallet) => View
  appOpen: (s: GateSession, w?: Wallet) => boolean
  shouldGate: (s: GateSession, route: string, w?: Wallet) => boolean
  isPublicRoute: (route: string) => boolean
  PUBLIC_ROUTES: readonly string[]
  mayRestoreSession: (x: { storageKeys: readonly string[]; walletName: string | null; search: string; bridgeName: string }) => boolean
  gateReason: (route: string, itemName?: string | null) => string | null
  SIGNED_IN_KEY: string
}
const flow = (await import(flowModule)) as {
  isOAuthReturn: (search: string) => boolean
  ONBOARD_KEY: string
  ONBOARD_TTL_MS: number
  saveOnboardWish: (s: Store, on: boolean, now: number) => void
  takeOnboardWish: (s: Store, now: number) => boolean
  isFreshLogin: (prev: string | null | undefined, oauthReturn: boolean) => boolean
  onboardQuery: (hash: string) => string | undefined
}
const { ROUTES } = (await import(routeModule)) as { ROUTES: readonly string[] }

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const base: GateSession = { enabled: true, ready: true, authenticated: false, failed: false, timedOut: false, restoring: false }
const s = (p: Partial<GateSession> = {}): GateSession => ({ ...base, ...p })
const noWallet: Wallet = { connected: false, connecting: false }
const PRIVATE = ROUTES.filter((r) => r !== 't' && r !== 'courier' && r !== 'u')
// every combination of the session flags and the wallet's
const ALL: { s: GateSession; w: Wallet }[] = []
for (let i = 0; i < 256; i++) {
  ALL.push({
    s: { enabled: !!(i & 1), ready: !!(i & 2), authenticated: !!(i & 4), failed: !!(i & 8), timedOut: !!(i & 16), restoring: !!(i & 32) },
    w: { connected: !!(i & 64), connecting: !!(i & 128) },
  })
}
const memStore = () => {
  const m = new Map<string, string>()
  return { m, store: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } }
}

test('auth gate: without Privy (no VITE_PRIVY_APP_ID) nothing is gated, as before', () => {
  for (const route of ROUTES) for (const x of ALL.filter((v) => !v.s.enabled)) assert.equal(appView(x.s, route, x.w), 'app', `${route} ${JSON.stringify(x)}`)
  for (const x of ALL.filter((v) => !v.s.enabled)) assert.equal(appOpen(x.s, x.w), true)
  assert.equal(mayRestoreSession({ storageKeys: [], walletName: null, search: '', bridgeName: 'TagiFi account' }), false)
  // the session reads no hint without Privy
  assert.match(src('auth/session.ts'), /function readRestoreHint\(\): boolean \{\s*if \(!privyEnabled\) return false/)
})

test('auth gate: signed out sees the sign-up screen at once on every other route; the splash only while a session may come back', () => {
  assert.ok(PRIVATE.length >= 15, 'the private routes are the rest of ROUTES')
  for (const route of PRIVATE) {
    assert.equal(appView(s(), route), 'gate', route)
    assert.equal(shouldGate(s(), route), true, route)
    // nothing to restore: the sign-up screen without waiting for Privy's code
    assert.equal(appView(s({ ready: false }), route), 'gate', route)
    // a session may come back (a login left in this browser, the return from Google, a remembered wallet): the splash
    // until Privy has answered, so a logged-in visitor never sees the sign-up screen flash
    assert.equal(appView(s({ ready: false, restoring: true }), route), 'splash', route)
    assert.equal(shouldGate(s({ ready: false, restoring: true }), route), false, route)
    assert.equal(appView(s({ restoring: true }), route, { connected: false, connecting: true }), 'splash', route)
    assert.equal(appView(s({ restoring: true }), route), 'gate', route)
    // after the restore phase a wallet picked on the sign-up screen connects with the screen left in place
    assert.equal(appView(s(), route, { connected: false, connecting: true }), 'gate', route)
  }
  // deep links are gated too, and the decision ignores the query (the hash is kept for after the login)
  for (const route of ['item', 'buy', 'sell', 'account', 'order', 'biz']) assert.equal(appView(s(), route), 'gate', route)
})

test('auth gate: the chip tap landing, the courier link and the public profile stay public', () => {
  assert.deepEqual([...PUBLIC_ROUTES], ['t', 'courier', 'u'])
  for (const r of PUBLIC_ROUTES) assert.ok(ROUTES.includes(r), `${r} is a route`)
  for (const route of PUBLIC_ROUTES) {
    assert.equal(isPublicRoute(route), true)
    for (const x of ALL) assert.equal(appView(x.s, route, x.w), 'app', `${route} ${JSON.stringify(x)}`)
    assert.equal(gateReason(route), null)
  }
  for (const route of PRIVATE) assert.equal(isPublicRoute(route), false, route)
  // the comment says why, next to the list
  const gate = src('auth/gate.ts')
  assert.match(gate, /genuine or reported stolen/)
  assert.match(gate, /Couriers have no account/)
  assert.match(gate, /a wallet's public profile/)
  // a chip's NDEF URL /t?picc=..&cmac=.. still becomes #/t (the public route)
  assert.match(src('main.tsx'), /pathname === '\/t'[\s\S]*#\/t\$\{window\.location\.search\}/)
  // a signed-out visitor on the chip page: the app, but not "open" (no tabs that only lead to the sign-up screen)
  assert.equal(appView(s(), 't'), 'app')
  assert.equal(appOpen(s()), false)
  assert.equal(appOpen(s({ authenticated: true })), true)
})

test('auth gate: logged in, a wallet used directly, Privy failed or too slow -> the app; logout -> the sign-up screen again', () => {
  for (const route of PRIVATE) {
    assert.equal(appView(s({ authenticated: true }), route), 'app', route)
    // a wallet connected directly (no Privy login) was the sign-in before accounts existed, and is offered still
    assert.equal(appView(s(), route, { connected: true, connecting: false }), 'app', route)
    assert.equal(appView(s({ ready: false, restoring: true }), route, { connected: true, connecting: false }), 'app', route)
    // Privy's chunk failed or crashed (PrivyFallback): nobody is locked out
    assert.equal(appView(s({ failed: true }), route), 'app', route)
    assert.equal(appView(s({ failed: true, ready: false, restoring: true }), route), 'app', route)
    // Privy not ready after PRIVY_READY_TIMEOUT_MS: the app opens and stays open
    assert.equal(appView(s({ timedOut: true, ready: false }), route), 'app', route)
    assert.equal(appView(s({ timedOut: true }), route), 'app', route)
  }
  // a returning user: splash, app; a logout: authenticated goes false while ready stays true
  const seq = [s({ ready: false, restoring: true }), s({ authenticated: true }), s({ authenticated: false })].map((x) => appView(x, 'scan'))
  assert.deepEqual(seq, ['splash', 'app', 'gate'])
  // a wallet-only visitor's Disconnect returns to the sign-up screen too
  assert.equal(appView(s(), 'scan', { connected: true, connecting: false }), 'app')
  assert.equal(appView(s(), 'scan', noWallet), 'gate')

  const session = src('auth/session.ts')
  assert.match(session, /failed: false,\s*timedOut: false,\s*restoring: readRestoreHint\(\),\s*waiting: false,/, 'flags start false; the hint is read once at load')
  assert.match(session, /PRIVY_READY_TIMEOUT_MS = 10_000/)
  // a logout clears timedOut, so it returns to the sign-up screen even after a slow start
  assert.match(src('auth/PrivyAuth.tsx'), /if \(!userId\) \{[\s\S]*?\.\.\.\(prev \? \{ timedOut: false \} : \{\}\)/)
  // the restore phase ends once Privy answered and no remembered wallet is still connecting
  assert.match(src('auth/useAppView.ts'), /if \(restoring && \(ready \|\| failed \|\| timedOut\) && !connecting\) patchSession\(\{ restoring: false \}\)/)
  assert.match(src('auth/useAppView.ts'), /const \{ connected, connecting \} = useWallet\(\)/)
})

test('auth gate: which page loads may bring a session back (the splash instead of the sign-up screen)', () => {
  const bridgeName = 'TagiFi account'
  const hint = (storageKeys: string[], walletName: string | null = null, search = '') => mayRestoreSession({ storageKeys, walletName, search, bridgeName })
  assert.equal(SIGNED_IN_KEY, 'halisi:signed-in')
  assert.equal(hint([]), false, 'a first visit: nothing to restore')
  assert.equal(hint(['halisi:theme', 'privy:caid', 'privy:saved-users']), false, "Privy's device id is not a session")
  assert.equal(hint([SIGNED_IN_KEY]), true, 'TagiFi saw a login last time')
  // Privy's own tokens: sessions from before the TagiFi mark existed
  for (const k of ['privy:token', 'privy:refresh_token', 'privy:cmabc123:token', 'privy:cmabc123:refresh_token']) assert.equal(hint([k]), true, k)
  assert.equal(hint([], 'Phantom'), true, 'a wallet used directly auto-connects')
  assert.equal(hint([], bridgeName), false, 'the TagiFi account needs a Privy session')
  assert.equal(hint([], null, '?privy_oauth_code=abc&privy_oauth_state=def&privy_oauth_provider=google'), true, 'back from Google')
  assert.equal(hint([], null, '?privy_oauth_code=abc'), false)

  // the mark follows Privy's answer; storage errors never break the page
  assert.match(src('auth/PrivyAuth.tsx'), /if \(ready\) rememberSignedIn\(authenticated\)/)
  const session = src('auth/session.ts')
  assert.match(session, /if \(on\) ls\?\.setItem\(SIGNED_IN_KEY, '1'\)\s*else ls\?\.removeItem\(SIGNED_IN_KEY\)/)
  assert.match(session, /JSON\.parse\(ls\.getItem\('walletName'\) \?\? 'null'\)/, "wallet-adapter's remembered wallet")
})

test('auth gate: a Google sign-up from the sign-up screen still onboards after the page reload', () => {
  const { m, store } = memStore()
  const t0 = 1_800_000_000_000
  // before the redirect: the sign-up screen's openAuth('signup', { onboard: true }) keeps the wish
  flow.saveOnboardWish(store, true, t0)
  assert.ok(m.has(flow.ONBOARD_KEY))
  // the page reloads on the way back: module state is gone, the address bar carries Privy's code
  const search = '?privy_oauth_code=c0de&privy_oauth_state=5tate&privy_oauth_provider=google'
  assert.equal(flow.isOAuthReturn(search), true)
  assert.equal(flow.isOAuthReturn(''), false)
  // Privy becomes ready only once that login is done: `before` goes from undefined straight to the user id
  assert.equal(flow.isFreshLogin(undefined, flow.isOAuthReturn(search)), true)
  assert.equal(flow.takeOnboardWish(store, t0 + 40_000), true)
  assert.equal(flow.takeOnboardWish(store, t0 + 41_000), false, 'read once')
  assert.equal(flow.onboardQuery('#/sell?item=X'), 'next=sell%3Fitem%3DX')

  // a session restored on an ordinary load is no login; a login in this tab is
  assert.equal(flow.isFreshLogin(undefined, false), false)
  assert.equal(flow.isFreshLogin(null, false), true)
  assert.equal(flow.isFreshLogin('did:privy:a', true), false)
  // a page in the middle of a purchase drops the wish; an old wish is ignored
  flow.saveOnboardWish(store, true, t0)
  flow.saveOnboardWish(store, false, t0 + 1)
  assert.equal(flow.takeOnboardWish(store, t0 + 2), false)
  flow.saveOnboardWish(store, true, t0)
  assert.equal(flow.takeOnboardWish(store, t0 + flow.ONBOARD_TTL_MS + 1), false)

  // wiring: openAuth stores the wish, PrivySessionSync reads the return once and onboards a fresh login
  const session = src('auth/session.ts')
  assert.match(session, /if \(ss\) saveOnboardWish\(ss, onboard, Date\.now\(\)\)/)
  assert.match(session, /if \(ss && takeOnboardWish\(ss, Date\.now\(\)\)\) v = true/)
  assert.match(session, /export const oauthReturnLoad: boolean = typeof window !== 'undefined' && isOAuthReturn\(window\.location\.search\)/)
  assert.match(session, /let oauthReturn = oauthReturnLoad\n/)
  const sync = src('auth/PrivyAuth.tsx')
  assert.match(sync, /const oauth = prev === undefined && takeOAuthReturn\(\)/)
  assert.match(sync, /const freshLogin = isFreshLogin\(prev, oauth\)/)
  assert.match(sync, /if \(freshLogin && takeOnboard\(\) && account === null && !window\.location\.hash\.startsWith\('#\/account'\)\) \{\s*go\('account', onboardQuery\(window\.location\.hash\)\)/)
})

test("auth gate: the onboarding's way back never carries a chip link or the courier's token", () => {
  assert.equal(flow.onboardQuery('#/item?a=abc'), 'next=item%3Fa%3Dabc')
  assert.equal(flow.onboardQuery('#/t?picc=00&cmac=11'), undefined)
  assert.equal(flow.onboardQuery('#/t'), undefined)
  assert.equal(flow.onboardQuery('#/courier?t=secret-token'), undefined)
  assert.equal(flow.onboardQuery('#/account'), undefined)
  assert.equal(flow.onboardQuery(''), undefined)
  // the courier's screen offers no login at all: no account control in the header, a logo that is not a link
  const app = src('App.tsx')
  assert.match(app, /\{!focused \? <AccountButton gated=\{!inApp\} \/> : privyMounted\(\) \? <AccountButton gated \/> : null\}/)
  assert.match(app, /component=\{focused \? 'span' : 'a'\}/)
  assert.doesNotMatch(src('pages/CourierPage.tsx'), /openAuth|AuthButtons/)
})

test('auth gate: App keeps the header (and Privy in it) mounted, fetches the page behind the splash, moves focus on a swap', () => {
  const app = src('App.tsx')
  assert.match(app, /const \{ view, open \} = useAppView\(route\)/)
  // the account control is rendered on the sign-up screen and the splash too (gated): Privy must load there
  assert.match(app, /<AccountButton gated=\{!inApp\} \/>/)
  assert.doesNotMatch(app, /\{inApp && <AccountButton/)
  assert.match(app, /\{view === 'gate' && <AuthGate route=\{route\} params=\{params\} \/>\}/)
  assert.match(app, /\{view === 'splash' && <AuthSplash \/>\}/)
  // no tabs and no page content in front of a signed-out visitor; no tabs on the chip page for them either
  assert.match(app, /const showTabs = open && !focused/)
  assert.match(app, /\{showTabs && <SectionTabs route=\{route\} business=\{business\} \/>\}/)
  assert.match(app, /\{inApp && \(\s*<Container component="main" id=\{MAIN_ID\} tabIndex=\{-1\}/)
  assert.doesNotMatch(app, /return <AuthGate/, 'no early return: that would unmount the header and Privy')
  // every route has its page in the import map, and the splash fetches it
  for (const r of ROUTES) assert.match(app, new RegExp(`\\b${r}: \\(\\) => import\\('\\./pages/`), r)
  assert.match(app, /satisfies Record<Route, \(\) => Promise<unknown>>/)
  assert.match(app, /if \(view === 'splash'\) PAGES\[route\]\(\)\.catch/)
  // focus: to the new screen's main region when the screen swaps and the focused button is gone
  const hook = src('auth/useAppView.ts')
  assert.match(hook, /if \(!prev \|\| prev === view\) return/)
  assert.match(hook, /if \(!active \|\| active === document\.body\) \{\s*document\.getElementById\(MAIN_ID\)\?\.focus\(\{ preventScroll: true \}\)/)
  // focus sits in Privy's dialog, the wallet list or the account menu when the swap happens: wait for it to close
  assert.match(hook, /active\.closest\('\[role="dialog"\], \[aria-modal="true"\], \[role="menu"\]'\)/)
  assert.match(src('components/AuthGate.tsx'), /component="main"\s*id=\{MAIN_ID\}\s*tabIndex=\{-1\}/)

  const button = src('components/AccountButton.tsx')
  assert.match(button, /componentDidCatch[\s\S]*patchSession\(\{ failed: true, waiting: false \}\)/)
  assert.match(button, /render\(\) \{\s*return this\.state\.failed \? <WalletMultiButton \/> : this\.props\.children/)
  assert.match(button, /if \(!privyEnabled\) return gated \? null : <WalletMultiButton \/>/)
  assert.match(button, /PRIVY_READY_TIMEOUT_MS/)
  // Privy unreachable: the app stops waiting, drops the pending login and shows the wallet button
  assert.match(button, /if \(!getSession\(\)\.ready\) patchSession\(\{ timedOut: true, waiting: false \}\)/)
  assert.match(button, /fallback=\{gated \? null : timedOut \? <WalletMultiButton \/> : <HeaderAuthButtons \/>\}/)
  assert.match(button, /<PrivyAccount menu=\{!gated\} \/>/)
  assert.match(src('components/PrivyAccountMenu.tsx'), /if \(!authenticated && !connected\) return session\.timedOut && !ready \? <WalletMultiButton \/> : <HeaderAuthButtons \/>/)
  assert.match(src('auth/PrivyAccount.tsx'), /\{menu && <PrivyAccountMenu \/>\}/)
  // a login asked for before Privy is ready shows a spinner, and one the app gave up on does not pop up later
  assert.match(src('auth/session.ts'), /patchSession\(\{ intent, waiting: true \}\)/)
  assert.match(src('auth/session.ts'), /return waiting && !ready \? intent : null/)
  assert.match(src('auth/PrivyAuth.tsx'), /if \(!authenticated && getSession\(\)\.waiting\) login\(\)\s*patchSession\(\{ waiting: false \}\)/)
  const buttons = src('components/AuthButtons.tsx')
  assert.equal((buttons.match(/loading=\{waiting === '(?:login|signup)'\}/g) ?? []).length, 4, 'header and inline buttons')
})

test('auth gate: the sign-up screen opens Privy with onboarding, says why it is there and leaves the hash alone', () => {
  const gate = src('components/AuthGate.tsx')
  assert.match(gate, /emphasis="key"[^>]*onClick=\{\(\) => openAuth\('signup', \{ onboard: true \}\)\}/)
  assert.match(gate, /openAuth\('login', \{ onboard: true \}\)/)
  assert.match(gate, /Google, email or a Solana wallet/)
  // the payment line follows the cluster (the local sandbox runs localnet)
  assert.match(gate, /cluster === 'devnet' \? 'Payments go wallet to wallet in devnet USDC\.' : `Payments go wallet to wallet in test USDC \(\$\{cluster\}\)\.`/)
  assert.match(gate, /src="\/icons\/icon\.svg"/)
  assert.match(gate, /component="h1"[^>]*>\s*TagiFi/)
  assert.doesNotMatch(gate, /\bgo\(|location\.hash/, 'the route the visitor asked for stays in the address bar')
  // a wallet without an account, as the chip page and the account menu offer
  assert.match(gate, /onClick=\{\(\) => setVisible\(true\)\}>\s*Use a Solana wallet directly/)
  // a phone held sideways: no icon and tighter spacing, so Sign up shows without scrolling
  assert.match(gate, /const SHORT = '@media \(max-height: 500px\)'/)
  assert.match(gate, /\[SHORT\]: \{ display: 'none' \}/)
  // the link the visitor followed (a shared item, Sell...) is named on the card
  assert.match(gate, /label=\{reason \?\? undefined\}/)
  assert.equal(gateReason('item', 'Galaxy A15 (phone)'), 'Sign up or log in to see Galaxy A15 (phone).')
  assert.equal(gateReason('item', null), 'Sign up or log in to see the item you were sent.')
  assert.equal(gateReason('short'), 'Sign up or log in to see the item you were sent.')
  assert.equal(gateReason('sell'), 'Sign up or log in to sell your item.')
  assert.equal(gateReason('scan'), null, 'the start page needs no reason')
  for (const r of PRIVATE.filter((x) => !['scan', 'issuer', 'sim', 'ledger'].includes(x))) assert.ok(gateReason(r), r)
  // the splash: a busy spinner after a moment, then a line when sign-in is slow
  assert.match(gate, /aria-busy="true"/)
  assert.match(gate, /prefers-reduced-motion/)
  assert.match(gate, /Still connecting to sign-in…/)
})

test('account menu: wallet and account settings at the top right', () => {
  const menu = src('components/PrivyAccountMenu.tsx')
  // the button: account and wallet on it, a real menu button
  assert.match(menu, /aria-haspopup="menu"/)
  assert.match(menu, /aria-expanded=\{open \? 'true' : undefined\}/)
  assert.match(menu, /aria-label=\{`Wallet and account: \$\{name\}, wallet \$\{shortAddr\}/)
  assert.match(menu, /list: \{ id: menuId, 'aria-labelledby': buttonId, 'aria-describedby': whoId \}/)
  // two groups, each a role="group" with a name; captions and the "who" block are not menu children
  assert.match(menu, /<MenuGroup label="Wallet">[\s\S]*<MenuGroup label="Account">/)
  assert.match(menu, /<Box component="ul" role="group" aria-label=\{label\}/)
  assert.match(menu, /<Box component="li" role="none"/)
  assert.match(menu, /<Box component="li" id=\{whoId\} aria-hidden/)
  assert.doesNotMatch(menu, /ListSubheader/)
  assert.doesNotMatch(menu, /<Typography variant="subtitle1"/, 'no heading inside the menu')
  // wallet: balances read only while the menu is open, copy, faucets, export of an embedded wallet, wallet switch
  assert.match(menu, /useWalletFunds\(open \? owner : null, config\?\.usdcMint \?\? null\)/)
  assert.match(menu, /Copy wallet address/)
  assert.match(menu, /href=\{USDC_FAUCET_URL\}[\s\S]*Get devnet USDC/)
  assert.match(menu, /href=\{SOL_FAUCET_URL\}[\s\S]*Get devnet SOL/)
  assert.match(menu, /canExport = authenticated && isEmbeddedAddress\(user, privyAddress\)/)
  assert.match(menu, /exportWallet\(\{ address: privyAddress \}\)/)
  assert.match(menu, /Use a wallet directly/)
  // account: profile (WhatsApp lives there), orders, business, 2-step verification, log out
  assert.match(menu, /goTo\('account'\)[\s\S]*Name, phone and WhatsApp/)
  assert.match(menu, /goTo\('orders'\)/)
  assert.match(menu, /goTo\('biz'\)/)
  assert.match(menu, /showMfaEnrollmentModal/)
  assert.match(menu, /await logout\(\)/)
  assert.match(src('lib/errors.ts'), /SOL_FAUCET_URL = 'https:\/\/faucet\.solana\.com'/)
})
