import { createContext, useContext } from 'react'
import type { PrivyBridgeAdapter } from './PrivyBridgeAdapter'

/** The "TagiFi account" adapter AppProviders put in WalletProvider's wallet list (null without a Privy app id). */
export const PrivyBridgeContext = createContext<PrivyBridgeAdapter | null>(null)

export const usePrivyBridge = (): PrivyBridgeAdapter | null => useContext(PrivyBridgeContext)
