import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { CssBaseline, ThemeProvider, useMediaQuery } from '@mui/material'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import '@solana/wallet-adapter-react-ui/styles.css'
import { endpoint } from '../lib/explorer'
import { makeTheme } from './theme'
import { NotifyProvider } from './NotifyProvider'

const wallets: never[] = [] // Wallet Standard wallets (Phantom, Solflare, Backpack...) are auto-detected

export function AppProviders({ children }: { children: ReactNode }) {
  const dark = useMediaQuery('(prefers-color-scheme: dark)')
  const theme = useMemo(() => makeTheme(dark ? 'dark' : 'light'), [dark])
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <NotifyProvider>
        <ConnectionProvider endpoint={endpoint}>
          <WalletProvider wallets={wallets} autoConnect>
            <WalletModalProvider>{children}</WalletModalProvider>
          </WalletProvider>
        </ConnectionProvider>
      </NotifyProvider>
    </ThemeProvider>
  )
}
