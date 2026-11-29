// How the "TagiFi account" wallet follows the Privy login (src/auth/accountWallet.ts, used by PrivyWalletBridge in
// src/auth/PrivyAuth.tsx): the pure decisions, then the real hook inside the real wallet-adapter WalletProvider with
// the real PrivyBridgeAdapter and simulated Privy state (a real Privy login cannot run here). The first login of a new
// user is the case that used to hang on "Preparing your wallet…" until a reload: the account was selected and connected
// in one commit, and its 'connect' fired before WalletProvider listened to it.
//
// No DOM: react-dom renders into a stub container (every component here renders null), with a window that is an
// EventTarget (Wallet Standard's registry dispatches on it) and an in-memory localStorage (wallet-adapter's walletName).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { StrictMode, createElement, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { BaseSignerWalletAdapter, WalletConnectionError, WalletReadyState } from '@solana/wallet-adapter-base'
import type { Adapter, WalletName } from '@solana/wallet-adapter-base'
import { Keypair, PublicKey } from '@solana/web3.js'
import type { Transaction, VersionedTransaction } from '@solana/web3.js'

// ---- the stub browser, before react-dom and wallet-adapter load ----
const mem = new Map<string, string>()
const g = globalThis as Record<string, unknown>
g.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size
  },
}
// navigator.wallets: the legacy Wallet Standard registry wallet-adapter still reads
g.window = Object.assign(new EventTarget(), { HTMLIFrameElement: class {}, localStorage: g.localStorage, navigator: { userAgent: 'node' } })
const noop = () => {}
const doc = { nodeType: 9, addEventListener: noop, removeEventListener: noop }
const container = () => ({ nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc, addEventListener: noop, removeEventListener: noop })

interface Root {
  render(node: ReactNode): void
  unmount(): void
}
interface WalletView {
  wallet: { adapter: Adapter } | null
  connected: boolean
  connecting: boolean
  publicKey: PublicKey | null
  select(name: WalletName | null): void
}
interface Signer {
  address: string
  signTransaction(serialized: Uint8Array): Promise<Uint8Array>
  signMessage(message: Uint8Array): Promise<Uint8Array>
}
type Bridge = BaseSignerWalletAdapter & {
  attached: boolean
  attach(s: Signer | null): void
}
interface AccountPick {
  before: boolean | null
  oauthReturn: boolean
  pending: boolean
  walletSelected: boolean
  bridgeSelected: boolean
}
interface ConnectState {
  bridgeSelected: boolean
  attached: boolean
  connected: boolean
  connecting: boolean
  bridgeConnected: boolean
}
// client modules untyped: the API tsconfig has no DOM types (same as privy-bridge.test.ts)
const reactDomClient: string = 'react-dom/client'
const walletReact: string = '@solana/wallet-adapter-react'
const accountModule: string = '../src/auth/accountWallet.ts'
const bridgeModule: string = '../src/auth/PrivyBridgeAdapter.ts'
const { createRoot } = (await import(reactDomClient)) as { createRoot(c: unknown): Root }
const { WalletProvider, useWallet } = (await import(walletReact)) as {
  WalletProvider: (p: { wallets: Adapter[]; autoConnect: unknown; localStorageKey: string; onError: () => void; children: ReactNode }) => ReactNode
  useWallet: () => WalletView
}
const { wantsAccount, connectStep, accountAutoConnect, useAccountWallet } = (await import(accountModule)) as {
  wantsAccount(p: AccountPick): boolean
  connectStep(s: ConnectState): 'connect' | 'announce' | null
  accountAutoConnect(b: Bridge): (a: Adapter) => Promise<boolean>
  useAccountWallet(i: { adapter: Bridge; ready: boolean; authenticated: boolean; signer: Signer | null; oauthReturn: boolean; login: () => void }): void
}
const { PrivyBridgeAdapter, PRIVY_BRIDGE_NAME } = (await import(bridgeModule)) as { PrivyBridgeAdapter: new () => Bridge; PRIVY_BRIDGE_NAME: string }

// ---- the pure decisions ----

test('account wallet: when the TagiFi account becomes the selected wallet', () => {
  const p = (x: Partial<AccountPick>): AccountPick => ({ before: true, oauthReturn: false, pending: false, walletSelected: false, bridgeSelected: false, ...x })
  // a login in this tab: always the account, also over a wallet connected directly
  assert.equal(wantsAccount(p({ before: false })), true)
  assert.equal(wantsAccount(p({ before: false, walletSelected: true })), true)
  // the return from Google's sign-in is a login too, although the page reloaded
  assert.equal(wantsAccount(p({ before: null, oauthReturn: true, walletSelected: true })), true)
  // a session restored on load: the account unless another wallet is selected (picked on purpose earlier)
  assert.equal(wantsAccount(p({ before: null })), true, 'nothing remembered, or a remembered wallet that is not installed')
  assert.equal(wantsAccount(p({ before: null, walletSelected: true })), false)
  assert.equal(wantsAccount(p({ before: null, walletSelected: true, bridgeSelected: true })), true)
  // logged in all along: a pick still waiting for the Privy wallet stays
  assert.equal(wantsAccount(p({ pending: true, walletSelected: true })), true)
  assert.equal(wantsAccount(p({ walletSelected: true })), false, 'another wallet picked while logged in stays')
  // ...and a user left with no wallet at all (a remembered wallet failed to connect, or disconnected itself) gets the account
  assert.equal(wantsAccount(p({})), true)
})

test('account wallet: connecting the selected account, and the missed connect', () => {
  const c = (x: Partial<ConnectState>): ConnectState => ({ bridgeSelected: true, attached: true, connected: false, connecting: false, bridgeConnected: false, ...x })
  assert.equal(connectStep(c({})), 'connect')
  assert.equal(connectStep(c({ bridgeSelected: false })), null)
  assert.equal(connectStep(c({ attached: false })), null, 'no Privy wallet yet: never connected while logged out')
  assert.equal(connectStep(c({ connected: true, bridgeConnected: true })), null)
  assert.equal(connectStep(c({ connecting: true })), null)
  // the bridge is connected but wallet-adapter is not: the bridge says 'connect' again
  assert.equal(connectStep(c({ bridgeConnected: true })), 'announce')
})

// ---- the real hook in the real WalletProvider ----

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: string, ok: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  const holds = () => {
    try {
      return ok()
    } catch {
      return false // not rendered yet
    }
  }
  while (!holds()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`)
    await sleep(5)
  }
}

/** A remembered external wallet ("Phantom") whose connect succeeds or is refused, after a moment. */
class FakeWallet extends BaseSignerWalletAdapter {
  name = 'Phantom' as WalletName<'Phantom'>
  url = 'https://phantom.app'
  icon = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'
  readyState = WalletReadyState.Installed
  supportedTransactionVersions = null
  publicKey: PublicKey | null = null
  connecting = false
  accept: boolean
  constructor(accept: boolean) {
    super()
    this.accept = accept
  }
  async connect(): Promise<void> {
    this.connecting = true
    await sleep(20)
    this.connecting = false
    if (!this.accept) {
      const err = new WalletConnectionError('User rejected the request')
      this.emit('error', err)
      throw err
    }
    this.publicKey = Keypair.generate().publicKey
    this.emit('connect', this.publicKey)
  }
  async disconnect(): Promise<void> {
    if (!this.publicKey) return
    this.publicKey = null
    this.emit('disconnect')
  }
  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    return tx
  }
}

interface PrivyState {
  ready: boolean
  authenticated: boolean
  signer: Signer | null
}
const signerFor = (kp: Keypair): Signer => ({ address: kp.publicKey.toBase58(), signTransaction: async (b) => b, signMessage: async () => new Uint8Array(64) })

let run = 0
/** One page load: WalletProvider as AppProviders sets it up, the hook as PrivyWalletBridge calls it. */
function page(opts: { strict: boolean; remembered?: string; external?: FakeWallet; oauthReturn?: boolean }) {
  const key = `walletName:${++run}`
  if (opts.remembered) mem.set(key, JSON.stringify(opts.remembered))
  const bridge = new PrivyBridgeAdapter()
  const wallets: Adapter[] = opts.external ? [bridge, opts.external] : [bridge]
  const autoConnect = accountAutoConnect(bridge)
  const logins = { count: 0 }
  const login = () => void logins.count++
  let view: WalletView | null = null
  function Probe({ privy }: { privy: PrivyState }) {
    useAccountWallet({ adapter: bridge, ...privy, oauthReturn: opts.oauthReturn ?? false, login })
    const w = useWallet()
    useLayoutEffect(() => {
      view = w
    })
    return null
  }
  const root = createRoot(container())
  const render = (privy: PrivyState) => {
    const tree = createElement(WalletProvider, { wallets, autoConnect, localStorageKey: key, onError: noop, children: createElement(Probe, { privy }) })
    root.render(opts.strict ? createElement(StrictMode, null, tree) : tree)
  }
  const v = () => {
    if (!view) throw new Error('not rendered')
    return view
  }
  const onAccount = () => v().wallet?.adapter === bridge
  const accountConnected = (addr: string) => onAccount() && v().connected && v().publicKey?.toBase58() === addr
  return { bridge, render, v, onAccount, accountConnected, logins, walletName: () => mem.get(key) ?? null, unmount: () => root.unmount() }
}

for (const strict of [true, false]) {
  const mode = strict ? ' (StrictMode)' : ''

  test(`account wallet: a new user's first login connects the account once Privy has made the wallet, without a reload${mode}`, async () => {
    const kp = Keypair.generate()
    const p = page({ strict })
    p.render({ ready: false, authenticated: false, signer: null }) // Privy loading
    p.render({ ready: true, authenticated: false, signer: null }) // the sign-up screen
    await sleep(20)
    p.render({ ready: true, authenticated: true, signer: null }) // logged in; Privy is still creating the wallet
    await sleep(20)
    assert.equal(p.v().connected, false)
    p.render({ ready: true, authenticated: true, signer: signerFor(kp) }) // the embedded wallet is there
    await until('the account connected', () => p.accountConnected(kp.publicKey.toBase58()))
    assert.equal(p.walletName(), JSON.stringify(PRIVY_BRIDGE_NAME))
    p.unmount()
  })

  test(`account wallet: the wallet already there at login, and the return from Google's sign-in${mode}`, async () => {
    const kp = Keypair.generate()
    const p = page({ strict })
    p.render({ ready: true, authenticated: false, signer: null })
    await sleep(10)
    p.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the account connected', () => p.accountConnected(kp.publicKey.toBase58()))
    p.unmount()

    // Google: the page reloads and Privy's first answer is already the logged-in user; the wallet comes a moment later
    const google = page({ strict, oauthReturn: true })
    google.render({ ready: false, authenticated: false, signer: null })
    google.render({ ready: true, authenticated: true, signer: null })
    await sleep(20)
    google.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the account connected after the Google return', () => google.accountConnected(kp.publicKey.toBase58()))
    google.unmount()
  })

  test(`account wallet: restored sessions: remembered account, a wallet that is not installed, a working external wallet${mode}`, async () => {
    const kp = Keypair.generate()
    // returning user: walletName remembered, Privy and its wallet answer after the page mounted
    const back = page({ strict, remembered: PRIVY_BRIDGE_NAME })
    back.render({ ready: false, authenticated: false, signer: null })
    await sleep(20)
    back.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the returning account connected', () => back.accountConnected(kp.publicKey.toBase58()))
    back.unmount()

    // a remembered wallet that is not installed (any more): the account
    const stale = page({ strict, remembered: 'Phantom' })
    stale.render({ ready: false, authenticated: false, signer: null })
    stale.render({ ready: true, authenticated: true, signer: null })
    await sleep(20)
    stale.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the account connected over a stale walletName', () => stale.accountConnected(kp.publicKey.toBase58()))
    stale.unmount()

    // a remembered external wallet that connects: picked on purpose earlier, so it stays
    const phantom = new FakeWallet(true)
    const ext = page({ strict, remembered: 'Phantom', external: phantom })
    ext.render({ ready: false, authenticated: false, signer: null })
    await until('Phantom auto-connected', () => ext.v().connected)
    ext.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await sleep(60)
    assert.equal(ext.v().wallet?.adapter, phantom)
    assert.equal(ext.v().connected, true)
    assert.equal(ext.bridge.connected, false)
    ext.unmount()
  })

  test(`account wallet: a remembered wallet that fails to connect falls back to the account${mode}`, async () => {
    const kp = Keypair.generate()
    const p = page({ strict, remembered: 'Phantom', external: new FakeWallet(false) })
    p.render({ ready: false, authenticated: false, signer: null })
    p.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the account connected after Phantom refused', () => p.accountConnected(kp.publicKey.toBase58()), 4000)
    p.unmount()
  })

  test(`account wallet: Google's sign-in over a directly connected wallet makes the account active${mode}`, async () => {
    const kp = Keypair.generate()
    const p = page({ strict, remembered: 'Phantom', external: new FakeWallet(true), oauthReturn: true })
    p.render({ ready: false, authenticated: false, signer: null })
    p.render({ ready: true, authenticated: true, signer: signerFor(kp) })
    await until('the account connected', () => p.accountConnected(kp.publicKey.toBase58()))
    p.unmount()
  })

  test(`account wallet: logged in, a wallet picked directly stays, a refused one falls back; logout disconnects${mode}`, async () => {
    const kp = Keypair.generate()
    const phantom = new FakeWallet(true)
    const p = page({ strict, external: phantom })
    const on = { ready: true, authenticated: true, signer: signerFor(kp) }
    p.render({ ready: true, authenticated: false, signer: null })
    await sleep(10)
    p.render(on)
    await until('the account connected', () => p.accountConnected(kp.publicKey.toBase58()))
    // "Use a wallet directly": Phantom, picked on purpose, stays the active wallet
    p.v().select(phantom.name)
    await until('Phantom connected', () => p.v().wallet?.adapter === phantom && p.v().connected)
    await sleep(40)
    assert.equal(p.v().wallet?.adapter, phantom)
    // back to the account ("Use my TagiFi account"), then a refused Phantom: the account again
    p.v().select(PRIVY_BRIDGE_NAME as WalletName)
    await until('the account connected again', () => p.accountConnected(kp.publicKey.toBase58()))
    phantom.accept = false
    p.v().select(phantom.name)
    await until('Phantom selected', () => p.v().wallet?.adapter === phantom)
    await until('the account after the refusal', () => p.accountConnected(kp.publicKey.toBase58()))
    // logout: the bridge is detached, disconnected and deselected; Privy's login is not opened
    p.render({ ready: true, authenticated: false, signer: null })
    await until('logged out', () => !p.v().connected && !p.onAccount())
    assert.equal(p.bridge.connected, false)
    assert.equal(p.walletName(), null)
    assert.equal(p.logins.count, 0)
    p.unmount()
  })
}

test('account wallet: logged out, the account picked in the wallet list opens the login and is never connected', async () => {
  const p = page({ strict: true })
  p.render({ ready: true, authenticated: false, signer: null })
  await sleep(10)
  p.v().select(PRIVY_BRIDGE_NAME as WalletName)
  await until('the login opened', () => p.logins.count === 1)
  await sleep(40)
  assert.equal(p.v().connected, false)
  assert.equal(p.bridge.connected, false)
  p.unmount()
})

test('account wallet: PrivyWalletBridge and AppProviders use these decisions', () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  assert.match(src('auth/PrivyAuth.tsx'), /useAccountWallet\(\{ adapter, ready, authenticated, signer, oauthReturn: oauthReturnLoad, login \}\)/)
  assert.match(src('providers/AppProviders.tsx'), /accountAutoConnect\(bridge\)/)
  // "Log out" ends the Privy session before it disconnects a wallet picked directly (no account re-selected meanwhile)
  const menu = src('components/PrivyAccountMenu.tsx')
  assert.ok(menu.indexOf('await logout()') < menu.indexOf('if (wallet && !usingAccount) await disconnect()'))
})
