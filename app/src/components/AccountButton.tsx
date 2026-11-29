import { Component, Suspense, lazy, useEffect } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui'
import { privyEnabled } from '../auth/privyConfig'
import { PRIVY_READY_TIMEOUT_MS, getSession, notePrivyMounted, patchSession, useSession } from '../auth/session'
import { HeaderAuthButtons } from './AuthButtons'

// Privy and its UI are a separate chunk, fetched when the header first renders. The sign-up screen and the public
// routes (#/t, #/courier) render without it; a visitor who may be logged in waits for it behind the splash
// (auth/gate.ts), at most PRIVY_READY_TIMEOUT_MS.
const PrivyAccount = lazy(() => import('../auth/PrivyAccount'))

/**
 * If Privy cannot load or crashes (offline, a new deployment replaced the chunk), the plain wallet button still works,
 * and the session's `failed` opens the app without the sign-up screen, so nobody is locked out.
 */
class PrivyFallback extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('Privy login is unavailable; showing the wallet button instead.', error, info.componentStack)
    patchSession({ failed: true, waiting: false })
  }

  render() {
    return this.state.failed ? <WalletMultiButton /> : this.props.children
  }
}

/**
 * Stop waiting for Privy after PRIVY_READY_TIMEOUT_MS (Privy unreachable, a very slow network): the sign-up screen or
 * the splash gives way to the app (auth/gate.ts), the header shows the plain wallet button until Privy answers, and a
 * login asked for meanwhile is dropped rather than popping up much later.
 */
function useReadyTimeout() {
  useEffect(() => {
    if (!privyEnabled) return
    notePrivyMounted()
    const t = window.setTimeout(() => {
      if (!getSession().ready) patchSession({ timedOut: true, waiting: false })
    }, PRIVY_READY_TIMEOUT_MS)
    return () => window.clearTimeout(t)
  }, [])
}

/**
 * Header account control (App keeps the header mounted, so Privy and its wallet bridge live as long as the page).
 * With VITE_PRIVY_APP_ID: "Log in" and "Sign up" (Google, email or wallet through Privy), then the wallet and account
 * menu (PrivyAccountMenu). `gated`: the sign-up screen, the splash or the courier's screen is showing; Privy still
 * loads (so the session becomes known and openAuth works) but the header shows no login control of its own.
 * Without the app id: the plain wallet-adapter button (none where `gated`).
 */
export function AccountButton({ gated = false }: { gated?: boolean }) {
  useReadyTimeout()
  const { timedOut } = useSession()
  if (!privyEnabled) return gated ? null : <WalletMultiButton />
  return (
    <PrivyFallback>
      {/* clickable while Privy's chunk loads: openAuth waits for it (and the app stops waiting after the timeout) */}
      <Suspense fallback={gated ? null : timedOut ? <WalletMultiButton /> : <HeaderAuthButtons />}>
        <PrivyAccount menu={!gated} />
      </Suspense>
    </PrivyFallback>
  )
}
