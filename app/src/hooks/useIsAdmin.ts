import { useWallet } from '@solana/wallet-adapter-react'
import { useData } from './useData'

/** The connected wallet is TagiFi's admin (Config.admin on chain). Inside DataProvider and WalletProvider. */
export function useIsAdmin(): boolean {
  const { publicKey, connected } = useWallet()
  const { config } = useData()
  return !!config && connected && !!publicKey && config.admin.equals(publicKey)
}
