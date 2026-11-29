import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import '@solana/wallet-adapter-react-ui/styles.css'
import '../theme.css' // after the wallet-adapter styles: restyles its button and modal for the glass theme
import { endpoint } from '../lib/explorer'
import { accountAutoConnect } from '../auth/accountWallet'
import { PrivyBridgeContext } from '../auth/bridgeContext'
import { PrivyBridgeAdapter } from '../auth/PrivyBridgeAdapter'
import { privyEnabled } from '../auth/privyConfig'
import { FeeNotice } from '../components/FeeNotice'
import { ThemeModeProvider } from './ThemeModeProvider'
import { NotifyProvider } from './NotifyProvider'

export function AppProviders({ children }: { children: ReactNode }) {
  // With a Privy app id, the "TagiFi account" (Privy login) is one more wallet next to the auto-detected Wallet
  // Standard wallets (Phantom, Solflare, Backpack...). Privy itself loads lazily in the header (AccountButton), and
  // its bridge component attaches the logged-in Privy wallet to this adapter. Without an app id nothing changes.
  const [bridge] = useState(() => (privyEnabled ? new PrivyBridgeAdapter() : null))
  const wallets = useMemo(() => (bridge ? [bridge] : []), [bridge])
  // never auto-connect the account while no Privy wallet is attached (logged out, or Privy still loading)
  const autoConnect = useMemo(() => (bridge ? accountAutoConnect(bridge) : true), [bridge])

  return (
    <ThemeModeProvider>
      <NotifyProvider>
        <ConnectionProvider endpoint={endpoint}>
          <WalletProvider wallets={wallets} autoConnect={autoConnect}>
            <WalletModalProvider>
              <PrivyBridgeContext.Provider value={bridge}>{children}</PrivyBridgeContext.Provider>
              {/* "Getting SOL for network fees…" while any page's transaction tops up the wallet (useSendTx) */}
              <FeeNotice />
            </WalletModalProvider>
          </WalletProvider>
        </ConnectionProvider>
      </NotifyProvider>
    </ThemeModeProvider>
  )
}
