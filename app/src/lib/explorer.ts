import { clusterApiUrl } from '@solana/web3.js'

export type AppCluster = 'devnet' | 'localnet'

export const cluster: AppCluster = import.meta.env.VITE_SOLANA_CLUSTER === 'localnet' ? 'localnet' : 'devnet'

export const endpoint: string =
  import.meta.env.VITE_RPC_URL || (cluster === 'localnet' ? 'http://127.0.0.1:8899' : clusterApiUrl('devnet'))

export const VERIFIER_URL: string = (import.meta.env.VITE_VERIFIER_URL || 'http://localhost:8791').replace(/\/$/, '')

const suffix = cluster === 'localnet' ? `?cluster=custom&customUrl=${encodeURIComponent(endpoint)}` : '?cluster=devnet'

export const explorerTxUrl = (signature: string) => `https://explorer.solana.com/tx/${signature}${suffix}`
export const explorerAddressUrl = (address: string) => `https://explorer.solana.com/address/${address}${suffix}`

export const shorten = (s: string, n = 4) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s)
