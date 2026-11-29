// The two-tap sale on the API side, against a stubbed Solana RPC (not HALISI_OFFLINE), so the real chain reads run:
// the seller's Sell tap is issued only to the chain owner of a registered, active item, and a Buy tap / STK push
// follows the listing's own terms (its window_secs and reserved buyer), decoded from accounts made with the real IDL.
import test from 'node:test'
import assert from 'node:assert/strict'
import nacl from 'tweetnacl'
import { readFileSync } from 'node:fs'

const PROGRAM_ID = 'BVyxdfudxxTNo5CWQPpDuoWPfcN2Zwu1Y4WFuPWjXCUq'
delete process.env.HALISI_OFFLINE
process.env.HALISI_PROGRAM_ID = PROGRAM_ID
process.env.SOLANA_RPC_URL = 'http://rpc.test.invalid'
for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'POSTGRES_URL', 'POSTGRES_CA_PEM', 'MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET'])
  delete process.env[k]
const { base58Encode } = await import('../api/_lib/util.js')
process.env.HALISI_TAP_VERIFIER_SECRET = base58Encode(nacl.sign.keyPair().secretKey)
process.env.HALISI_PAYMENT_ORACLE_SECRET = base58Encode(nacl.sign.keyPair().secretKey)

const { processTap } = await import('../api/_lib/tap.js')
const { mintChip, nextTap } = await import('../api/_lib/sim.js')
const { startStk } = await import('../api/_lib/mpesa.js')
const { itemPda, salePda, fetchSale } = await import('../api/_lib/chain.js')
const { parseTapMessage, ACTIONS } = await import('../api/_lib/attestation.js')
const { SALE_WINDOW_SECS, DELIVERY_WINDOW_SECS } = await import('../api/_lib/sale-window.js')
const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
const { Keypair, PublicKey } = await import('@solana/web3.js')

// ---- stubbed RPC: getAccountInfo from `accounts` (program-owned), getSlot -------------------------------------
const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')) as { address: string }
const coder = new BorshAccountsCoder(idl as never)
const accounts = new Map<string, Buffer>()
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const req = JSON.parse(String(init.body)) as { method: string; params: [string] }
  let result: unknown
  if (req.method === 'getSlot') result = 1_000_000
  else if (req.method === 'getAccountInfo') {
    const data = accounts.get(req.params[0])
    result = { context: { slot: 1 }, value: data ? { data: [data.toString('base64'), 'base64'], owner: PROGRAM_ID, lamports: 1, executable: false } : null }
  } else throw new Error(`unexpected RPC ${req.method}`)
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const key = () => Keypair.generate().publicKey
const code = (c: string, status?: number) => (e: { code?: string; status?: number }) => e.code === c && (status === undefined || e.status === status)

/** A registered item on the stubbed chain for a fresh virtual chip. */
async function chainItem(o: { owner: InstanceType<typeof PublicKey>; stolen?: boolean; lastCounter?: number }) {
  const chip = await mintChip('two-tap')
  const chipHash = Buffer.from(chip.chipHash, 'hex')
  const item = itemPda(chipHash)
  accounts.set(
    item.toBase58(),
    await coder.encode('Item', {
      chip_hash: Array.from(chipHash), issuer: key(), owner: o.owner, status: o.stolen ? { Stolen: {} } : { Active: {} }, name: 'Phone',
      category: 'phone', serial_hash: Array(32).fill(0), last_counter: o.lastCounter ?? 3, transfer_count: 1,
      registered_ts: new BN(1), stolen_ts: new BN(0), stolen_report_hash: Array(32).fill(0), bump: 255,
    }),
  )
  return { chip, item, sale: salePda(item) }
}

/** The Sale account at `sale`, in the program's layout (window_secs and reserved_buyer appended). */
async function listSale(
  sale: InstanceType<typeof PublicKey>,
  o: { item: InstanceType<typeof PublicKey>; seller: InstanceType<typeof PublicKey>; createdTs: number; windowSecs?: number; reserved?: InstanceType<typeof PublicKey> },
) {
  accounts.set(
    sale.toBase58(),
    await coder.encode('Sale', {
      item: o.item, seller: o.seller, price_usdc: new BN(5_000_000), price_kes: new BN(650), created_ts: new BN(o.createdTs), bump: 254,
      window_secs: new BN(o.windowSecs ?? SALE_WINDOW_SECS), reserved_buyer: o.reserved ?? PublicKey.default,
    }),
  )
}

test('Sell tap: only the chain owner gets one (NOT_OWNER before the claim); never for an unknown or stolen item', async () => {
  const owner = key()
  const { chip, item } = await chainItem({ owner })
  const t = await nextTap(chip.uid)
  assert.ok(t.counter > 3, 'the virtual chip continues above the on-chain last_counter')
  await assert.rejects(processTap({ url: t.url, action: 'Sell' }), code('NO_ACTOR', 400))
  await assert.rejects(processTap({ url: t.url, action: 'Sell', actor: key().toBase58() }), (e: { code?: string; status?: number; message?: string }) =>
    e.code === 'NOT_OWNER' && e.status === 403 && /owner/.test(e.message ?? ''))
  // the refusals did not spend the tap: the owner's request with the same URL gets it
  const r = await processTap({ url: t.url, action: 'Sell', actor: owner.toBase58(), item: item.toBase58() })
  assert.equal(r.counter, t.counter)
  assert.equal(r.item, item.toBase58())
  const m = parseTapMessage(Buffer.from(r.attestation.message, 'base64'))
  assert.ok(m)
  assert.equal(m.action, ACTIONS.Sell)
  assert.equal(new PublicKey(m.actor).toBase58(), owner.toBase58())
  assert.equal(new PublicKey(m.item).toBase58(), item.toBase58())
  await assert.rejects(processTap({ url: t.url, action: 'Sell', actor: owner.toBase58() }), code('REPLAY'))

  const stolen = await chainItem({ owner, stolen: true })
  await assert.rejects(processTap({ url: (await nextTap(stolen.chip.uid)).url, action: 'Sell', actor: owner.toBase58() }), code('ITEM_STOLEN', 409))
  const unknown = await mintChip('not registered')
  await assert.rejects(processTap({ url: (await nextTap(unknown.uid)).url, action: 'Sell', actor: owner.toBase58() }), code('UNKNOWN_ITEM', 404))
})

test('Buy tap and STK push follow the listing on chain: its reserved buyer and its own (delivery) window', async () => {
  const seller = key()
  const buyer = key()
  const other = key()
  const { chip, item, sale } = await chainItem({ owner: seller })
  const now = Math.floor(Date.now() / 1000)
  // a delivery listing reserved for `buyer`, armed 11 minutes ago: past the in-person window, inside its own
  await listSale(sale, { item, seller, createdTs: now - SALE_WINDOW_SECS - 60, windowSecs: DELIVERY_WINDOW_SECS, reserved: buyer })
  const s = await fetchSale(sale)
  assert.equal(s?.windowSecs, DELIVERY_WINDOW_SECS)
  assert.equal(s?.reservedBuyer, buyer.toBase58())

  const t = await nextTap(chip.uid)
  await assert.rejects(processTap({ url: t.url, action: 'Buy', actor: other.toBase58() }), code('NOT_RESERVED_BUYER', 403))
  const buy = await processTap({ url: t.url, action: 'Buy', actor: buyer.toBase58(), item: item.toBase58() })
  assert.equal(buy.counter, t.counter, 'the refused request did not spend the tap')
  const stk = { sale: sale.toBase58(), phone: '0712345678', amountKes: 650 }
  assert.equal((await startStk({ ...stk, buyer: buyer.toBase58(), tap: buy.attestation })).mock, true)

  // someone else's valid Buy tap (taken while the sale was open to anyone) cannot start an STK push once it is reserved
  await listSale(sale, { item, seller, createdTs: now })
  const otherTap = await processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: other.toBase58() })
  await listSale(sale, { item, seller, createdTs: now, reserved: buyer })
  await assert.rejects(startStk({ ...stk, buyer: other.toBase58(), tap: otherTap.attestation }), code('NOT_RESERVED_BUYER', 403))

  // the delivery window ends after DELIVERY_WINDOW_SECS; an in-person listing after SALE_WINDOW_SECS
  await listSale(sale, { item, seller, createdTs: now - DELIVERY_WINDOW_SECS - 1, windowSecs: DELIVERY_WINDOW_SECS })
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: buyer.toBase58() }), (e: { code?: string; message?: string }) =>
    e.code === 'SALE_EXPIRED' && /24-hour/.test(e.message ?? ''))
  // (another created_ts than the listing `buyer` started paying above, whose M-Pesa grace would still let them tap)
  await listSale(sale, { item, seller, createdTs: now - SALE_WINDOW_SECS - 100 })
  await assert.rejects(processTap({ url: (await nextTap(chip.uid)).url, action: 'Buy', actor: buyer.toBase58() }), code('SALE_EXPIRED', 409))
  await assert.rejects(startStk({ ...stk, buyer: buyer.toBase58(), tap: buy.attestation }), code('SALE_EXPIRED', 409))
})
