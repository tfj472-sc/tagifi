import { useEffect, useRef } from 'react'
import type { Adapter } from '@solana/wallet-adapter-base'
import { useWallet } from '@solana/wallet-adapter-react'
import type { PrivyBridgeAdapter, PrivySigner } from './PrivyBridgeAdapter'

/**
 * How the "TagiFi account" wallet-adapter wallet follows the Privy login: when to select it, when to connect it.
 * No Privy import: PrivyWalletBridge (auth/PrivyAuth.tsx) feeds in Privy's state, and test/account-wallet.test.ts
 * runs the same hook inside the real WalletProvider with simulated Privy state.
 */

/** What decides whether the account should be the selected wallet, for a logged-in user. */
export interface AccountPick {
  /** Privy's login state before this answer; null for its first answer on this page load. */
  before: boolean | null
  /** This page load is Privy's return from Google's sign-in (Privy finishes that login while the page loads). */
  oauthReturn: boolean
  /** A selection decided earlier still waits for the account's Privy wallet. */
  pending: boolean
  /** Some wallet is selected in wallet-adapter (the account or another one). */
  walletSelected: boolean
  /** The selected wallet is the account. */
  bridgeSelected: boolean
}

/**
 * Whether the account should become the selected wallet (once its Privy wallet is ready), for a logged-in user.
 * - A login in this tab, or the return from Google's sign-in (a login, although the page reloaded): yes.
 * - A session restored on page load: yes, unless another wallet is selected (picked on purpose earlier).
 * - Logged in all along: a selection still waiting stays; and with no wallet selected at all (a remembered wallet
 *   that failed to connect, or one that disconnected itself), the account again, so a logged-in user always has one.
 */
export function wantsAccount(p: AccountPick): boolean {
  if (p.before === false || (p.before === null && p.oauthReturn)) return true
  if (p.before === null) return !p.walletSelected || p.bridgeSelected
  return p.pending || !p.walletSelected
}

/** What wallet-adapter and the bridge say about the connection, for connectStep. */
export interface ConnectState {
  bridgeSelected: boolean
  /** The account's Privy wallet is attached to the bridge. */
  attached: boolean
  /** wallet-adapter's own view (useWallet().connected / .connecting). */
  connected: boolean
  connecting: boolean
  /** The bridge's view: it has a public key (PrivyBridgeAdapter.connected). */
  bridgeConnected: boolean
}

/**
 * How to bring the selected account to "connected": 'connect' through wallet-adapter; 'announce' when the bridge is
 * connected but wallet-adapter missed its 'connect' event (the bridge's connect() then says it again); null: nothing
 * to do (not selected, no Privy wallet yet, connected or connecting).
 */
export function connectStep(s: ConnectState): 'connect' | 'announce' | null {
  if (!s.bridgeSelected || !s.attached || s.connected || s.connecting) return null
  return s.bridgeConnected ? 'announce' : 'connect'
}

/** WalletProvider's autoConnect: any remembered wallet, but the account only while a Privy wallet is attached. */
export const accountAutoConnect =
  (bridge: PrivyBridgeAdapter) =>
  async (adapter: Adapter): Promise<boolean> =>
    adapter !== bridge || bridge.attached

export interface AccountWalletInput {
  adapter: PrivyBridgeAdapter
  /** Privy has loaded and knows whether someone is logged in. */
  ready: boolean
  authenticated: boolean
  /** The logged-in user's Privy wallet; null while logged out or while Privy is still creating it. */
  signer: PrivySigner | null
  /** This page load is Privy's return from Google's sign-in (auth/session.ts oauthReturnLoad). */
  oauthReturn: boolean
  /** Opens Privy's login. */
  login: () => void
}

/**
 * Keeps the account in step with Privy. Inside WalletProvider.
 * - Logged in and the Privy wallet ready: the bridge signs with it, and the account is selected (see wantsAccount)
 *   and connected as soon as the wallet is there, also when Privy creates it only after the login.
 * - Logged out: the bridge is detached, which disconnects it. It is never connected while logged out.
 * - The account picked in the wallet list while logged out opens the Privy login.
 */
export function useAccountWallet({ adapter, ready, authenticated, signer, oauthReturn, login }: AccountWalletInput): void {
  const { wallet, connected, connecting, select, connect } = useWallet()
  const bridgeSelected = wallet?.adapter === adapter

  // 1. point the bridge at the current Privy wallet (null after logout, which disconnects it)
  useEffect(() => {
    adapter.attach(signer)
  }, [adapter, signer])

  // 2. select the account once its Privy wallet is ready
  const authBefore = useRef<boolean | null>(null) // null until Privy is ready
  const pending = useRef(false)
  useEffect(() => {
    if (!ready) return
    const before = authBefore.current
    authBefore.current = authenticated
    if (!authenticated) {
      pending.current = false
      return
    }
    pending.current = wantsAccount({ before, oauthReturn, pending: pending.current, walletSelected: !!wallet, bridgeSelected })
    if (pending.current && signer) {
      pending.current = false
      if (!bridgeSelected) select(adapter.name)
    }
  }, [ready, authenticated, signer, wallet, bridgeSelected, select, adapter, oauthReturn])

  // 3. connect the account when it is selected and its Privy wallet is ready. This runs in the same commit as the
  // selection, before WalletProvider subscribes to the newly selected wallet; the bridge's connect() announces one
  // microtask later, once it listens (PrivyBridgeAdapter.connect)
  useEffect(() => {
    const step = connectStep({ bridgeSelected, attached: !!signer, connected, connecting, bridgeConnected: adapter.connected })
    if (step === 'connect') connect().catch(() => {}) // the error also reaches WalletProvider
    else if (step === 'announce') adapter.connect().catch(() => {})
  }, [bridgeSelected, signer, connected, connecting, connect, adapter])

  // 4. picked in the wallet list while logged out: log in first. A selection left over from an earlier session is dropped.
  const selectedBefore = useRef(bridgeSelected)
  useEffect(() => {
    const before = selectedBefore.current
    selectedBefore.current = bridgeSelected
    if (!ready || authenticated || !bridgeSelected) return
    if (before) select(null)
    else login()
  }, [ready, authenticated, bridgeSelected, select, login])
}
