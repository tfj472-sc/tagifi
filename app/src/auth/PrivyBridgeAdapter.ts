import {
  BaseMessageSignerWalletAdapter,
  WalletNotConnectedError,
  WalletNotReadyError,
  WalletReadyState,
  WalletSignMessageError,
  WalletSignTransactionError,
  isVersionedTransaction,
} from '@solana/wallet-adapter-base'
import type { TransactionOrVersionedTransaction, WalletName } from '@solana/wallet-adapter-base'
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js'
import type { TransactionVersion } from '@solana/web3.js'

/**
 * What the bridge needs from the Privy wallet the user logged in with (embedded wallet, or the external wallet
 * Privy connected). PrivyWalletBridge builds it from Privy's useSignTransaction / useSignMessage, so this file has
 * no Privy import and the app's chain code keeps talking to an ordinary wallet-adapter wallet.
 */
export interface PrivySigner {
  /** base58 address of the Privy Solana wallet */
  address: string
  /** Wire-format transaction in, signed wire-format transaction out (Privy shows its own confirmation UI). */
  signTransaction(serialized: Uint8Array): Promise<Uint8Array>
  /** Ed25519 signature of the raw message bytes. */
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export const PRIVY_BRIDGE_NAME = 'TagiFi account' as WalletName<'TagiFi account'>

// The TagiFi app icon (96 px PNG of /icons/icon-192.png), inlined so the wallet list never waits for a request
const ICON = 'data:image/png;base64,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'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Legacy transactions may carry signatures of other signers already, so serialize without requiring or checking them. */
export function serializeForSigning(tx: Transaction | VersionedTransaction): Uint8Array {
  return isVersionedTransaction(tx) ? tx.serialize() : new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))
}

/** Read the signed bytes back as the same kind of transaction that went in. */
export function deserializeSigned<T extends Transaction | VersionedTransaction>(original: T, signed: Uint8Array): T {
  return (isVersionedTransaction(original) ? VersionedTransaction.deserialize(signed) : Transaction.from(signed)) as T
}

/**
 * A wallet-adapter wallet ("TagiFi account") whose keys live in Privy. useAnchorWallet, useWallet().signMessage,
 * sendTransaction and the rest of the app use it like Phantom. It is connected only while a Privy wallet is attached
 * (PrivyWalletBridge attaches it after a Privy login and detaches it on logout).
 */
export class PrivyBridgeAdapter extends BaseMessageSignerWalletAdapter<'TagiFi account'> {
  name = PRIVY_BRIDGE_NAME
  url = 'https://www.privy.io'
  icon = ICON
  readyState = WalletReadyState.Installed
  supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set<TransactionVersion>(['legacy', 0])
  publicKey: PublicKey | null = null
  connecting = false

  private signer: PrivySigner | null = null

  /** A Privy wallet is attached (the user is logged in to Privy and their Solana wallet is ready). */
  get attached(): boolean {
    return this.signer !== null
  }

  /**
   * Point the bridge at a Privy wallet, or at none (logout). Called on every render of PrivyWalletBridge so the
   * newest Privy hook functions are used; only an address change is announced to wallet-adapter.
   */
  attach(signer: PrivySigner | null): void {
    const before = this.signer?.address ?? null
    this.signer = signer
    const after = signer?.address ?? null
    if (before === after || !this.publicKey) return
    if (after) {
      // same account switch as a Wallet Standard wallet: a new 'connect' with the new key
      this.publicKey = new PublicKey(after)
      this.emit('connect', this.publicKey)
    } else {
      this.publicKey = null
      this.emit('disconnect')
    }
  }

  async connect(): Promise<void> {
    if (this.publicKey) {
      // already connected: say it again. wallet-adapter asks only while it thinks this wallet is not connected,
      // so it missed the 'connect'; a silent return would leave it waiting for the wallet until a reload
      this.emit('connect', this.publicKey)
      return
    }
    if (!this.signer) {
      const err = new WalletNotReadyError('Log in to your TagiFi account first')
      this.emit('error', err)
      throw err
    }
    this.connecting = true
    try {
      // WalletProvider subscribes to a newly selected wallet in its own effect, which React runs after the effects of
      // its children. PrivyWalletBridge selects the account and connects it in one commit, so a 'connect' said at
      // once would reach no listener. One microtask later the whole effect pass is done and WalletProvider listens.
      await Promise.resolve()
      const signer = this.signer
      if (this.publicKey || !signer) return // connected by a call that overtook this one, or logged out meanwhile
      this.publicKey = new PublicKey(signer.address)
      this.emit('connect', this.publicKey)
    } finally {
      this.connecting = false
    }
  }

  /** Only drops the wallet-adapter connection; the Privy session stays (log out is in the account menu). */
  async disconnect(): Promise<void> {
    if (!this.publicKey) return
    this.publicKey = null
    this.emit('disconnect')
  }

  async signTransaction<T extends TransactionOrVersionedTransaction<this['supportedTransactionVersions']>>(transaction: T): Promise<T> {
    const signer = this.connectedSigner()
    try {
      const signed = await signer.signTransaction(serializeForSigning(transaction))
      return deserializeSigned(transaction, signed)
    } catch (e) {
      const err = new WalletSignTransactionError(message(e), e)
      this.emit('error', err)
      throw err
    }
  }

  async signMessage(msg: Uint8Array): Promise<Uint8Array> {
    const signer = this.connectedSigner()
    try {
      return await signer.signMessage(msg)
    } catch (e) {
      const err = new WalletSignMessageError(message(e), e)
      this.emit('error', err)
      throw err
    }
  }

  private connectedSigner(): PrivySigner {
    const signer = this.signer
    if (!signer || !this.publicKey || signer.address !== this.publicKey.toBase58()) {
      const err = new WalletNotConnectedError()
      this.emit('error', err)
      throw err
    }
    return signer
  }
}
