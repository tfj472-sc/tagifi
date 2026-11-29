import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { PrivyProvider, useIdentityToken, useLogin, usePrivy } from '@privy-io/react-auth'
import type { PrivyClientConfig } from '@privy-io/react-auth'
import { toSolanaWalletConnectors, useSignMessage, useSignTransaction, useWallets } from '@privy-io/react-auth/solana'
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import { useWallet } from '@solana/wallet-adapter-react'
import { useThemeMode } from '../hooks/useThemeMode'
import { go } from '../hooks/useRoute'
import { apiAccountMe, setAuthTokenSource } from '../lib/api'
import { friendlyError } from '../lib/errors'
import { endpoint } from '../lib/explorer'
import { useAccountWallet } from './accountWallet'
import { isFreshLogin, onboardQuery } from './loginFlow'
import type { PrivyBridgeAdapter, PrivySigner } from './PrivyBridgeAdapter'
import { PRIVY_APP_ID, PRIVY_CHAIN, accountLabel, pickPrivyWallet, wsEndpoint } from './privyConfig'
import { getSession, oauthReturnLoad, patchSession, registerAccountReloader, registerAuthOpener, rememberSignedIn, takeOAuthReturn, takeOnboard, useSession } from './session'
import type { AuthIntent } from './session'

/** The login modal's wording: sign-up (new users) or log-in. */
const COPY: Record<AuthIntent, { landingHeader: string; loginMessage: string }> = {
  signup: { landingHeader: 'Create your TagiFi account', loginMessage: 'Buy and sell genuine goods. We set up your Solana wallet for you.' },
  login: { landingHeader: 'Log in to TagiFi', loginMessage: 'Welcome back. Check, buy and sell genuine goods.' },
}

/**
 * Privy: log in with Google, email or a Solana wallet; users without a wallet get an embedded Solana wallet;
 * 2-step verification (passkey or authenticator app) is enrolled from the account menu. Privy's modal follows the
 * app's light / dark mode. Must sit inside ThemeModeProvider.
 */
export function PrivyAuthProvider({ children }: { children: ReactNode }) {
  const { resolved } = useThemeMode()
  const { intent } = useSession()
  // created once: the connectors object keeps listening for Wallet Standard wallets (Phantom, Solflare, ...)
  const [solana] = useState(() => ({
    connectors: toSolanaWalletConnectors(),
    rpcs: {
      [PRIVY_CHAIN]: { rpc: createSolanaRpc(endpoint), rpcSubscriptions: createSolanaRpcSubscriptions(wsEndpoint(endpoint)) },
    },
  }))
  const config = useMemo<PrivyClientConfig>(
    () => ({
      loginMethods: ['google', 'email', 'wallet'],
      appearance: {
        theme: resolved,
        accentColor: '#9945FF',
        walletChainType: 'solana-only',
        // Solana wallets only (the default list is the WalletConnect registry, mostly Ethereum wallets)
        walletList: ['detected_solana_wallets', 'phantom', 'solflare', 'backpack', 'jupiter'],
        logo: '/icons/icon.svg',
        ...COPY[intent],
      },
      embeddedWallets: { solana: { createOnLogin: 'users-without-wallets' }, ethereum: { createOnLogin: 'off' } },
      // Phantom and others reject a wallet login whose chain is not the one they are on
      externalWallets: { solana: { connectors: solana.connectors, chain: PRIVY_CHAIN } },
      solana: { rpcs: solana.rpcs },
    }),
    [resolved, solana, intent],
  )
  return (
    <PrivyProvider appId={PRIVY_APP_ID} config={config}>
      {children}
    </PrivyProvider>
  )
}

/**
 * Keeps the "TagiFi account" wallet-adapter wallet in step with Privy (auth/accountWallet.ts useAccountWallet). Inside
 * PrivyAuthProvider and WalletProvider.
 *
 * - Logged in and the Privy wallet ready: the adapter signs with it. A login in this tab (Google's sign-in, which
 *   reloads the page, included) makes the account the active wallet; a session restored on load does too, unless
 *   another wallet was picked on purpose; a logged-in user left with no wallet gets the account again.
 * - Logged out: the adapter is detached, which disconnects it. It is never connected while logged out.
 * - The account picked in the wallet list while logged out opens the Privy login.
 */
export function PrivyWalletBridge({ adapter }: { adapter: PrivyBridgeAdapter }) {
  const { ready, authenticated, user } = usePrivy()
  const { ready: walletsReady, wallets } = useWallets()
  const { signTransaction } = useSignTransaction()
  const { signMessage } = useSignMessage()
  const { wallet, select } = useWallet()
  const bridgeSelected = wallet?.adapter === adapter

  // Privy creates the embedded wallet of a new user only after the login: the signer appears a render or two later
  const privyWallet = ready && authenticated && walletsReady ? pickPrivyWallet(user, wallets) : null
  const signer = useMemo<PrivySigner | null>(
    () =>
      privyWallet && {
        address: privyWallet.address,
        signTransaction: async (transaction) => (await signTransaction({ transaction, wallet: privyWallet, chain: PRIVY_CHAIN })).signedTransaction,
        signMessage: async (message) => (await signMessage({ message, wallet: privyWallet })).signature,
      },
    [privyWallet, signTransaction, signMessage],
  )

  // latest values for the Privy login callbacks
  const latest = useRef({ bridgeSelected, authenticated, select })
  useEffect(() => {
    latest.current = { bridgeSelected, authenticated, select }
  })
  const { login } = useLogin({
    onError: () => {
      // the login opened from the wallet list was closed: drop the half-picked account
      const l = latest.current
      if (l.bridgeSelected && !l.authenticated) l.select(null)
    },
  })

  useAccountWallet({ adapter, ready, authenticated, signer, oauthReturn: oauthReturnLoad, login })
  return null
}

/**
 * Publishes Privy's state to the session store (auth/session.ts) so pages can read it without Privy's code, gives the
 * API client its tokens (signed-in calls), opens the login when a page asks (openAuth), and loads the TagiFi profile.
 * After a login that asked for onboarding (the sign-up screen and the header ask for it), a user without a profile
 * lands on #/account?next=<the route they were on>; everyone else stays on the route. That includes Google's
 * sign-in, which reloads the page (the wish is in sessionStorage, the return is told by Privy's address-bar code).
 * Inside PrivyAuthProvider.
 */
export function PrivySessionSync() {
  const { ready, authenticated, user, getAccessToken } = usePrivy()
  const { identityToken } = useIdentityToken()
  const { login } = useLogin()
  const userId = authenticated ? user?.id ?? null : null
  const label = authenticated ? accountLabel(user, null) : null

  // API tokens: read through a ref so the source is registered once and always has the newest functions
  const tokens = useRef({ getAccessToken, identityToken })
  useEffect(() => {
    tokens.current = { getAccessToken, identityToken }
  })
  useEffect(() => {
    setAuthTokenSource(async () => ({ accessToken: await tokens.current.getAccessToken(), identityToken: tokens.current.identityToken }))
    return () => setAuthTokenSource(null)
  }, [])

  // the login opener: wait until Privy is ready, and let the new wording reach the provider's config first. A request
  // the app gave up on (PRIVY_READY_TIMEOUT_MS clears `waiting`) does not pop the login up later.
  const [want, setWant] = useState(0)
  const handled = useRef(0)
  useEffect(() => {
    registerAuthOpener(() => setWant((n) => n + 1))
    return () => registerAuthOpener(null)
  }, [])
  useEffect(() => {
    if (want === handled.current || !ready) return
    handled.current = want
    if (!authenticated && getSession().waiting) login()
    patchSession({ waiting: false })
  }, [want, ready, authenticated, login])

  // the profile of the logged-in user
  const loadSeq = useRef(0)
  const load = useMemo(
    () => async () => {
      const seq = ++loadSeq.current
      try {
        const r = await apiAccountMe()
        if (seq === loadSeq.current) patchSession({ account: r.account, accountError: null })
        return r.account
      } catch (e) {
        // pages stop waiting (null) and show the error; the onboarding redirect is skipped (undefined)
        if (seq === loadSeq.current) patchSession({ account: null, accountError: friendlyError(e) })
        return undefined
      }
    },
    [],
  )
  useEffect(() => {
    registerAccountReloader(load)
    return () => registerAccountReloader(null)
  }, [load])

  useEffect(() => {
    patchSession({ ready, authenticated, userId, label })
    // the next visit shows the splash (a session to restore) or the sign-up screen at once (auth/gate.ts)
    if (ready) rememberSignedIn(authenticated)
  }, [ready, authenticated, userId, label])

  // load the profile whenever the user changes; after a fresh login, onboard a user without one
  const before = useRef<string | null | undefined>(undefined) // undefined until Privy is ready
  useEffect(() => {
    if (!ready) return
    const prev = before.current
    before.current = userId
    const oauth = prev === undefined && takeOAuthReturn()
    if (!userId) {
      loadSeq.current++
      // a logout (prev was a user) returns to the sign-up screen, even after the app stopped waiting for Privy
      patchSession({ account: undefined, accountError: null, ...(prev ? { timedOut: false } : {}) })
      return
    }
    if (prev === userId) return
    const freshLogin = isFreshLogin(prev, oauth)
    patchSession({ account: undefined, accountError: null })
    void load().then((account) => {
      if (freshLogin && takeOnboard() && account === null && !window.location.hash.startsWith('#/account')) {
        go('account', onboardQuery(window.location.hash))
      }
    })
  }, [ready, userId, load])

  return null
}
