import { useEffect, useRef } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import type { Route } from '../hooks/useRoute'
import { MAIN_ID, appOpen, appView } from './gate'
import type { AppView } from './gate'
import { patchSession, useSession } from './session'

/**
 * App's screen for the route (auth/gate.ts appView) from the session and the wallet adapter, and whether the whole
 * app is open to the visitor (`open`: false on a public route for someone not signed in, so App hides the tabs that
 * would only lead to the sign-up screen). Also ends the restore phase, and moves focus when the screen swaps.
 */
export function useAppView(route: Route): { view: AppView; open: boolean } {
  const session = useSession()
  const { connected, connecting } = useWallet()
  const wallet = { connected, connecting }
  const { restoring, ready, failed, timedOut } = session

  // the restore phase ends once Privy has answered (or given up) and no remembered wallet is still connecting; from
  // then on a wallet picked on the sign-up screen connects with the screen left in place
  useEffect(() => {
    if (restoring && (ready || failed || timedOut) && !connecting) patchSession({ restoring: false })
  }, [restoring, ready, failed, timedOut, connecting])

  const view = appView(session, route, wallet)
  useFocusOnSwap(view)
  return { view, open: appOpen(session, wallet) }
}

/** How long a swap waits for a dialog (Privy's, the wallet list) to close before it gives up on moving focus. */
const DIALOG_WAIT_MS = 30_000

/**
 * The sign-up screen and the app swap under the visitor (a login, a logout, a wallet connected or disconnected): the
 * focused button is gone, so focus falls to the page body. Start on the new screen's main region instead. Focus often
 * sits in a dialog or menu when the swap happens (Privy's login, the wallet list, the account menu's Log out) and only
 * falls to the body once it closes, so this waits for that; focus somewhere else on the page is left alone. Not on the
 * first screen of the page, and the splash in between does not count.
 */
function useFocusOnSwap(view: AppView) {
  const last = useRef<AppView | null>(null)
  useEffect(() => {
    if (view === 'splash') return
    const prev = last.current
    last.current = view
    if (!prev || prev === view) return
    const started = Date.now()
    const timer = window.setInterval(() => {
      const active = document.activeElement
      if (!active || active === document.body) {
        document.getElementById(MAIN_ID)?.focus({ preventScroll: true })
        window.clearInterval(timer)
      } else if (!active.closest('[role="dialog"], [aria-modal="true"], [role="menu"]') || Date.now() - started > DIALOG_WAIT_MS) {
        window.clearInterval(timer)
      }
    }, 100)
    return () => window.clearInterval(timer)
  }, [view])
}
