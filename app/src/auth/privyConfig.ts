import type { User, WalletWithMetadata } from '@privy-io/react-auth'
import type { ConnectedStandardSolanaWallet } from '@privy-io/react-auth/solana'
import { shorten } from '../lib/explorer'

/** Public Privy app id (build time). Without it the app shows the plain wallet-adapter connect button. */
export const PRIVY_APP_ID: string = (import.meta.env.VITE_PRIVY_APP_ID ?? '').trim()
export const privyEnabled: boolean = PRIVY_APP_ID !== ''

/**
 * The chain Privy signs for. Privy's RPC for it is the app's own endpoint (see PrivyAuthProvider), so on a localnet
 * build Privy's confirmation screen reads the local validator.
 */
export const PRIVY_CHAIN = 'solana:devnet' as const

/** Same rule as @solana/web3.js's Connection: http(s) -> ws(s), and an explicit port moves up by one. */
export function wsEndpoint(http: string): string {
  const u = new URL(http)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  if (u.port) u.port = String(Number(u.port) + 1)
  return u.toString()
}

const isSolanaWallet = (a: User['linkedAccounts'][number]): a is WalletWithMetadata => a.type === 'wallet' && a.chainType === 'solana'
const isEmbedded = (a: WalletWithMetadata) => a.walletClientType === 'privy' || a.walletClientType === 'privy-v2' || a.connectorType === 'embedded'

/**
 * The Privy wallet the user's TagiFi account signs with: their embedded Solana wallet first, else the external
 * wallet they logged in with. A wallet Privy merely detected (not linked to this user) is never used.
 */
export function pickPrivyWallet(user: User | null, wallets: ConnectedStandardSolanaWallet[]): ConnectedStandardSolanaWallet | null {
  if (!user) return null
  const linked = user.linkedAccounts.filter(isSolanaWallet)
  const embedded = linked.filter(isEmbedded).sort((a, b) => (a.walletIndex ?? 0) - (b.walletIndex ?? 0))
  for (const e of embedded) {
    const w = wallets.find((x) => x.address === e.address)
    if (w) return w
  }
  return wallets.find((x) => linked.some((a) => a.address === x.address)) ?? null
}

/** Whether `address` is the user's Privy embedded Solana wallet (the one Privy can export the key of). */
export function isEmbeddedAddress(user: User | null, address: string | null): boolean {
  return !!user && !!address && user.linkedAccounts.some((a) => isSolanaWallet(a) && isEmbedded(a) && a.address === address)
}

/** Header label: the email, else the Google name, else the short wallet address. */
export function accountLabel(user: User | null, address: string | null): string {
  return user?.email?.address || user?.google?.name || user?.google?.email || (address ? shorten(address) : 'Account')
}
