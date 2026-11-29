import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'

// The "TagiFi account" wallet-adapter wallet that signs through Privy (src/auth/PrivyBridgeAdapter.ts). Privy is
// replaced by a local keypair that signs the wire bytes the way a Wallet Standard wallet does. No network.
// The client module is loaded untyped: the API tsconfig has node types only (same as photo.test.ts).
interface Signer {
  address: string
  signTransaction(serialized: Uint8Array): Promise<Uint8Array>
  signMessage(message: Uint8Array): Promise<Uint8Array>
}
interface Bridge {
  name: string
  readyState: string
  icon: string
  connected: boolean
  publicKey: PublicKey | null
  attach(s: Signer | null): void
  connect(): Promise<void>
  on(event: string, fn: (...args: never[]) => void): void
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>
  signMessage(m: Uint8Array): Promise<Uint8Array>
}
const clientModule: string = '../src/auth/PrivyBridgeAdapter.ts'
const { PrivyBridgeAdapter, PRIVY_BRIDGE_NAME } = (await import(clientModule)) as { PrivyBridgeAdapter: new () => Bridge; PRIVY_BRIDGE_NAME: string }

const blockhash = new PublicKey(new Uint8Array(32).fill(7)).toBase58()
const transfer = (from: PublicKey, to: PublicKey) => SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: 1 })
const legacyTx = (payer: PublicKey) => new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight: 1 })

function fakePrivy(kp: Keypair) {
  const s = {
    address: kp.publicKey.toBase58(),
    calls: 0,
    async signTransaction(bytes: Uint8Array) {
      s.calls++
      const tx = VersionedTransaction.deserialize(bytes) // reads legacy messages too
      tx.sign([kp])
      return tx.serialize()
    },
    async signMessage(m: Uint8Array) {
      return nacl.sign.detached(m, kp.secretKey)
    },
  }
  return s
}

async function connectedBridge(kp: Keypair, signer: Signer = fakePrivy(kp)) {
  const a = new PrivyBridgeAdapter()
  a.on('error', () => {})
  a.attach(signer)
  await a.connect()
  return a
}

test('privy bridge: never connects without a Privy wallet', async () => {
  const a = new PrivyBridgeAdapter()
  a.on('error', () => {})
  assert.equal(a.name, PRIVY_BRIDGE_NAME)
  assert.equal(a.readyState, 'Installed')
  // the TagiFi app icon, inlined as a PNG so the wallet list never waits for a request
  assert.match(a.icon, /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
  await assert.rejects(a.connect(), /Log in/)
  assert.equal(a.connected, false)
})

test('privy bridge: account switch and logout reach wallet-adapter as connect / disconnect', async () => {
  const a = new PrivyBridgeAdapter()
  const events: string[] = []
  a.on('connect', (pk: PublicKey) => events.push(`connect ${pk.toBase58()}`))
  a.on('disconnect', () => events.push('disconnect'))
  const k1 = Keypair.generate()
  const k2 = Keypair.generate()
  a.attach(fakePrivy(k1))
  assert.deepEqual(events, [], 'attaching alone does not connect')
  await a.connect()
  a.attach(fakePrivy(k1)) // newer Privy hook functions, same address: silent
  a.attach(fakePrivy(k2))
  a.attach(null)
  assert.deepEqual(events, [`connect ${k1.publicKey.toBase58()}`, `connect ${k2.publicKey.toBase58()}`, 'disconnect'])
  assert.equal(a.publicKey, null)
})

test('privy bridge: connect announces after the caller has finished, and again when asked while connected', async () => {
  // PrivyWalletBridge selects and connects the account in one commit; WalletProvider subscribes to it later in that
  // same effect pass. A listener added right after connect() is called must still hear the 'connect'
  const kp = Keypair.generate()
  const a = new PrivyBridgeAdapter()
  a.attach(fakePrivy(kp))
  const heard: string[] = []
  const done = a.connect()
  a.on('connect', (pk: PublicKey) => heard.push(pk.toBase58()))
  await done
  assert.deepEqual(heard, [kp.publicKey.toBase58()])
  assert.equal(a.connected, true)
  // wallet-adapter asks again only when it missed the event: the bridge says it again instead of a silent no-op
  await a.connect()
  assert.deepEqual(heard, [kp.publicKey.toBase58(), kp.publicKey.toBase58()])
  // logged out while connecting: no connection
  const b = new PrivyBridgeAdapter()
  b.attach(fakePrivy(kp))
  const pending = b.connect()
  b.attach(null)
  await pending
  assert.equal(b.connected, false)
})

test('privy bridge: legacy transaction partially signed by another signer keeps both signatures', async () => {
  const owner = Keypair.generate()
  const extra = Keypair.generate()
  const a = await connectedBridge(owner)
  const tx = legacyTx(owner.publicKey).add(transfer(owner.publicKey, extra.publicKey), transfer(extra.publicKey, owner.publicKey))
  tx.partialSign(extra) // what sendTransaction(tx, connection, { signers }) does before the wallet signs
  const signed = await a.signTransaction(tx)
  assert.ok(signed instanceof Transaction)
  assert.equal(signed.signatures.length, 2)
  assert.ok(signed.verifySignatures())
  assert.doesNotThrow(() => signed.serialize())
})

test('privy bridge: v0 transaction comes back as a VersionedTransaction', async () => {
  const owner = Keypair.generate()
  const a = await connectedBridge(owner)
  const msg = new TransactionMessage({ payerKey: owner.publicKey, recentBlockhash: blockhash, instructions: [transfer(owner.publicKey, Keypair.generate().publicKey)] }).compileToV0Message()
  const signed = await a.signTransaction(new VersionedTransaction(msg))
  assert.ok(signed instanceof VersionedTransaction)
  assert.equal(signed.version, 0)
  assert.ok(nacl.sign.detached.verify(signed.message.serialize(), signed.signatures[0], owner.publicKey.toBytes()))
})

test('privy bridge: signAllTransactions and signMessage use the Privy wallet', async () => {
  const owner = Keypair.generate()
  const privy = fakePrivy(owner)
  const a = await connectedBridge(owner, privy)
  const all = await a.signAllTransactions([0, 1].map(() => legacyTx(owner.publicKey).add(transfer(owner.publicKey, Keypair.generate().publicKey))))
  assert.equal(privy.calls, 2)
  assert.ok(all.every((t) => (t as Transaction).verifySignatures()))
  const m = new TextEncoder().encode('HALISI photo')
  assert.ok(nacl.sign.detached.verify(m, await a.signMessage(m), owner.publicKey.toBytes()))
})

test('privy bridge: a declined signature is a wallet-adapter error; nothing signs after logout', async () => {
  const owner = Keypair.generate()
  const declined = async () => {
    throw new Error('User rejected the request')
  }
  const a = await connectedBridge(owner, { address: owner.publicKey.toBase58(), signTransaction: declined, signMessage: declined })
  const tx = legacyTx(owner.publicKey).add(transfer(owner.publicKey, owner.publicKey))
  await assert.rejects(a.signTransaction(tx), (e: Error) => e.name === 'WalletSignTransactionError' && /User rejected/.test(e.message))
  await assert.rejects(a.signMessage(new Uint8Array([1])), (e: Error) => e.name === 'WalletSignMessageError')
  a.attach(null)
  await assert.rejects(a.signMessage(new Uint8Array([1])), (e: Error) => e.name === 'WalletNotConnectedError')
})
