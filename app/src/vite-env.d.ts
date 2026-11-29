/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SOLANA_CLUSTER?: string
  readonly VITE_RPC_URL?: string
  /** Public Privy app id; unset = no Privy login, the plain wallet button only */
  readonly VITE_PRIVY_APP_ID?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
