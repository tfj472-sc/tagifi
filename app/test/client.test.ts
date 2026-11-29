// Pure client modules (app/src/lib) that the pages and the buy flow are built from: the M-Pesa checkout state
// machine, the joins over the polled chain data, the account offsets used in getProgramAccounts filters, and the
// formatting helpers that UI text is derived from.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Keypair, PublicKey } from '@solana/web3.js'
import { MPESA_IDLE, MPESA_LOST_CODES, mpesaActive, mpesaCanStart, mpesaInit, mpesaReducer } from '../src/lib/mpesaCheckout'
import type { MpesaPhase } from '../src/lib/mpesaCheckout'
import type { MpesaStatus } from '../src/lib/api'
import { historyOf, issuerOf, itemAt, listedItems, ownedBy, saleOf } from '../src/lib/selectors'
import type { IssuerView, ItemView, RecordView, SaleView } from '../src/lib/model'
import { RECEIPT_SALE_ITEM_OFFSET, TRANSFER_RECORD_ITEM_OFFSET } from '../src/lib/chain/layout'
import { durationLabels, fmtUsdc, parseUsdc, usdcDecimal } from '../src/lib/format'
import { usdcInput } from '../src/lib/listing'
import { isPubkey, parseKey } from '../src/lib/pubkey'

const att = { message: 'bQ==', signature: 'cw==', pubkey: '11111111111111111111111111111111' }
const status = (s: Partial<MpesaStatus> & Pick<MpesaStatus, 'status'>): MpesaStatus => ({ mock: true, sale: 'S', buyer: 'B', amountKes: 650, ...s })

test('M-Pesa checkout: idle -> waiting -> paid / failed; pending and late answers change nothing', () => {
  let s: MpesaPhase = MPESA_IDLE
  assert.equal(mpesaCanStart(s), true)
  assert.equal(mpesaActive(s), false)
  s = mpesaReducer(s, { type: 'started', id: 'A' })
  assert.deepEqual(s, { phase: 'waiting', id: 'A' })
  assert.equal(mpesaActive(s), true)
  assert.equal(mpesaCanStart(s), false)
  assert.equal(mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'pending' }) }), s)
  // paid needs both the receipt and the oracle's attestation
  assert.equal(mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'paid', receipt: 'R1' }) }), s)
  assert.equal(mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'paid', attestation: att }) }), s)
  const paid = mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'paid', receipt: 'R1', attestation: att }) })
  assert.deepEqual(paid, { phase: 'paid', id: 'A', receipt: 'R1', att })
  assert.equal(mpesaActive(paid), true)
  assert.equal(mpesaCanStart(paid), false)
  // an answer for another checkout, or one that arrives after the state moved on, is ignored
  assert.equal(mpesaReducer(s, { type: 'status', id: 'B', status: status({ status: 'failed' }) }), s)
  assert.equal(mpesaReducer(paid, { type: 'status', id: 'A', status: status({ status: 'failed' }) }), paid)
  // failed, with the API's reason or a default; the buyer may start again
  const failed = mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'failed', reason: 'Request cancelled by user' }) })
  assert.deepEqual(failed, { phase: 'failed', reason: 'Request cancelled by user' })
  assert.deepEqual(mpesaReducer(s, { type: 'status', id: 'A', status: status({ status: 'failed' }) }), { phase: 'failed', reason: 'Payment was not completed' })
  assert.equal(mpesaCanStart(failed), true)
  assert.equal(mpesaActive(failed), false)
  assert.deepEqual(mpesaReducer(failed, { type: 'started', id: 'C' }), { phase: 'waiting', id: 'C' })
})

test('M-Pesa checkout: a known checkout is resumed (waiting from the start); an unknown one ends the wait', () => {
  assert.deepEqual(mpesaInit(undefined), MPESA_IDLE)
  assert.deepEqual(mpesaInit(''), MPESA_IDLE)
  const s = mpesaInit('ck_1')
  assert.deepEqual(s, { phase: 'waiting', id: 'ck_1' })
  // the poll then reaches paid, which is what sends complete_mpesa_sale by itself
  assert.equal(mpesaReducer(s, { type: 'status', id: 'ck_1', status: status({ status: 'paid', receipt: 'R1', attestation: att }) }).phase, 'paid')
  // the API does not know it (expired, invalid): idle, so the buyer can pay; a late "lost" for another id is ignored
  assert.deepEqual(mpesaReducer(s, { type: 'lost', id: 'ck_1' }), MPESA_IDLE)
  assert.equal(mpesaReducer(s, { type: 'lost', id: 'other' }), s)
  const paid = mpesaReducer(s, { type: 'status', id: 'ck_1', status: status({ status: 'paid', receipt: 'R1', attestation: att }) })
  assert.equal(mpesaReducer(paid, { type: 'lost', id: 'ck_1' }), paid)
  assert.deepEqual([...MPESA_LOST_CODES], ['NOT_FOUND', 'BAD_ID'])
})

const key = () => Keypair.generate().publicKey
const itemView = (address: PublicKey, owner: PublicKey, issuer: PublicKey, stolen = false): ItemView => ({
  address, chipHash: '00'.repeat(32), issuer, owner, stolen, name: 'x', category: 'phone', serialHash: [], lastCounter: 1,
  transferCount: 1, registeredTs: 1, stolenTs: 0, reportHash: [],
})

test('selectors: the same join for a PublicKey or its base58 string, in the order given', () => {
  const [a, b, c, owner, other, auth] = [key(), key(), key(), key(), key(), key()]
  const items = [itemView(a, owner, auth), itemView(b, other, auth), itemView(c, owner, auth, true)]
  const sales: SaleView[] = [a, c].map((item) => ({ address: key(), item, seller: owner, priceUsdc: 1n, priceKes: 0n, createdTs: 1, windowSecs: 600, reservedBuyer: null }))
  const issuers: IssuerView[] = [{ address: key(), authority: auth, name: 'Shop', approved: true, items: 3 }]
  const rec = (item: PublicKey, index: number): RecordView => ({ address: key(), item, index, from: owner, to: owner, kind: 'Register', priceUsdc: 0n, priceKes: 0n, ts: index })
  const records = [rec(a, 1), rec(b, 0), rec(a, 0)]

  assert.equal(itemAt(items, b), items[1])
  assert.equal(itemAt(items, b.toBase58()), items[1])
  assert.equal(itemAt(items, key()), undefined)
  assert.equal(itemAt(items, 'not a key'), undefined)
  assert.equal(saleOf(sales, a), sales[0])
  assert.equal(saleOf(sales, a.toBase58()), sales[0])
  assert.equal(saleOf(sales, b), undefined)
  assert.equal(issuerOf(issuers, auth), issuers[0])
  assert.equal(issuerOf(issuers, auth.toBase58()), issuers[0])
  assert.equal(issuerOf(issuers, owner), undefined)
  assert.deepEqual(historyOf(records, a), [records[0], records[2]])
  assert.deepEqual(ownedBy(items, owner), [items[0], items[2]])
  // the shop: listed items only, never a stolen one or a listing without a known item
  const orphan: SaleView = { ...sales[0], item: key() }
  assert.deepEqual(listedItems([...sales, orphan], items), [{ sale: sales[0], item: items[0] }])
})

test('account offsets used in getProgramAccounts filters match the IDL layout (BorshAccountsCoder)', async () => {
  // Anchor's CommonJS entry: Node cannot see its named exports statically, so import it dynamically (as api.test does)
  const { BorshAccountsCoder, BN } = await import('@anchor-lang/core')
  const idl = JSON.parse(readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8'))
  const coder = new BorshAccountsCoder(idl as never)
  const item = key()
  const rec = await coder.encode('TransferRecord', {
    item, index: 3, from: key(), to: key(), kind: { SaleMpesa: {} }, price_usdc: new BN(0), price_kes: new BN(650), ts: new BN(9), slot: new BN(10), bump: 1,
  })
  assert.deepEqual(rec.subarray(TRANSFER_RECORD_ITEM_OFFSET, TRANSFER_RECORD_ITEM_OFFSET + 32), item.toBuffer())
  const receipt = await coder.encode('ReceiptUsed', { buyer: key(), sale_item: item, bump: 2 })
  assert.deepEqual(receipt.subarray(RECEIPT_SALE_ITEM_OFFSET, RECEIPT_SALE_ITEM_OFFSET + 32), item.toBuffer())
})

test('format helpers: exact USDC decimals, price inputs and duration wording', () => {
  for (const [units, s] of [[0n, '0'], [1n, '0.000001'], [120_500_000n, '120.5'], [200_000_000n, '200'], [-5n, '-0.000005'], [18_446_744_073_709_551_615n, '18446744073709.551615']] as const)
    assert.equal(usdcDecimal(units), s)
  for (const v of [1n, 120_500_000n, 249_994_999n, 18_446_744_073_709_551_615n]) assert.equal(parseUsdc(usdcInput(v)), v)
  assert.equal(usdcInput(0n), '')
  assert.equal(fmtUsdc(120_500_000n, 'en-US'), '120.5')
  assert.deepEqual(durationLabels(600), { long: '10 minutes', short: '10 min', adj: '10-minute' })
  assert.deepEqual(durationLabels(60), { long: '1 minute', short: '1 min', adj: '1-minute' })
  assert.deepEqual(durationLabels(90), { long: '90 seconds', short: '90 s', adj: '90-second' })
  assert.deepEqual(durationLabels(86_400), { long: '24 hours', short: '24 h', adj: '24-hour' })
  assert.deepEqual(durationLabels(3600), { long: '1 hour', short: '1 h', adj: '1-hour' })
  const k = key()
  assert.equal(parseKey(k.toBase58())?.equals(k), true)
  assert.equal(parseKey('not a key'), null)
  assert.equal(isPubkey(' ' + key().toBase58()), false) // spelled exactly; callers trim typed input themselves
})
