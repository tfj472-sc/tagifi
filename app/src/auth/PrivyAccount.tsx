import { PrivyAccountMenu } from '../components/PrivyAccountMenu'
import { usePrivyBridge } from './bridgeContext'
import { PrivyAuthProvider, PrivySessionSync, PrivyWalletBridge } from './PrivyAuth'

/**
 * Everything that needs Privy, loaded lazily by AccountButton: the sign-up screen and the public routes (#/t,
 * #/courier) render without waiting for Privy's code; a visitor who may be signed in waits behind the splash until
 * Privy is ready (at most PRIVY_READY_TIMEOUT_MS), while App fetches the page's own code. It sits in the header, which
 * App keeps mounted on every screen (the sign-up screen and the splash too), so the Privy session and the bridge live
 * as long as the page and a login is seen as a login (onboarding, wallet pick).
 * `menu`: show the wallet and account menu (off while the sign-up screen, the splash or the courier's screen shows).
 * Privy's modals are portals on document.body, so where the provider sits does not matter for them.
 */
export default function PrivyAccount({ menu = true }: { menu?: boolean }) {
  const bridge = usePrivyBridge()
  return (
    <PrivyAuthProvider>
      <PrivySessionSync />
      {bridge && <PrivyWalletBridge adapter={bridge} />}
      {menu && <PrivyAccountMenu />}
    </PrivyAuthProvider>
  )
}
