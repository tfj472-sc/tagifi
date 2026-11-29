import { clusterApiUrl } from '@solana/web3.js'

export type AppCluster = 'devnet' | 'localnet'

export const cluster: AppCluster = import.meta.env.VITE_SOLANA_CLUSTER === 'localnet' ? 'localnet' : 'devnet'

export const endpoint: string =
  import.meta.env.VITE_RPC_URL || (cluster === 'localnet' ? 'http://127.0.0.1:8899' : clusterApiUrl('devnet'))


const suffix = cluster === 'localnet' ? `?cluster=custom&customUrl=${encodeURIComponent(endpoint)}` : '?cluster=devnet'

export const explorerTxUrl = (signature: string) => `https://explorer.solana.com/tx/${signature}${suffix}`
export const explorerAddressUrl = (address: string) => `https://explorer.solana.com/address/${address}${suffix}`

// kept here for the many pages that import it with the explorer links (it lives in lib/format.ts, which tests can import)
export { shorten } from './format'
