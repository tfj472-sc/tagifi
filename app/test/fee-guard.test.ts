// SOL for every user-signed transaction (app/src/lib/feeGuard.ts, run by useSendTx before the simulation): what a
// transaction needs (fees, the rent of the accounts it creates, the wallet's own rent exemption), read from the real
// instructions; who can top a short wallet up (airdrop, the free sponsor, or a plain reason); the top-up itself (once,
// one transaction at a time per wallet, never for a wallet that already holds enough); and the words the user sees
// when it is not possible, including the AccountNotFound backstop.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import nacl from 'tweetnacl'
import { Connection, Ed25519Program, Keypair, PublicKey } from '@solana/web3.js'
import type { TransactionInstruction } from '@solana/web3.js'
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import type { Attestation, TapResult } from '../src/lib/api'
import { attestationIx } from '../src/lib/attest'
import { ApiError, FeeError, LOW_SOL_TEXT, NO_SOL_TEXT, NeedProfileError, TxError, friendlyError, solHelp } from '../src/lib/errors'
import {
  ACCOUNT_SPACE,
  DEFAULT_RENT_PER_BYTE,
  FEE_MARGIN_LAMPORTS,
  FUNDING_WAIT,
  LAMPORTS_PER_SIGNATURE,
  RENT_EFFECTS,
  SPONSOR_TOPUP_LAMPORTS,
  TOKEN_ACCOUNT_SPACE,
  USED_WAIT,
  WALLET_RENT_LAMPORTS,
  actionCost,
  ensureFunds,
  fundingError,
  fundingPlan,
  maxLamports,
  oneAtATime,
  rentExemptLamports,
  rentPerByte,
  topUpContextOf,
  txCost,
} from '../src/lib/feeGuard'
import type { FeeAction, FundingDeps, TopUpContext, TopUpSources, TxCost } from '../src/lib/feeGuard'
import { halisiIxs } from '../src/lib/ixs'
import type { HalisiProgram } from '../src/lib/program'
import { configPda, receiptPda, salePda, xferPda } from '../src/lib/pdas'

const idlText = readFileSync(new URL('../src/program/idl/halisi.json', import.meta.url), 'utf8')
const idl = JSON.parse(idlText) as { instructions: { name: string }[] }
const programRs = readFileSync(new URL('../../anchor/programs/halisi/src/lib.rs', import.meta.url), 'utf8')
// Anchor's CommonJS entry: Node cannot see its named exports statically (as client.test.ts does)
const { AnchorProvider, BN, BorshAccountsCoder, Program } = await import('@anchor-lang/core')

const key = () => Keypair.generate().publicKey
const rent = (a: keyof typeof ACCOUNT_SPACE) => rentExemptLamports(ACCOUNT_SPACE[a])
const fee = (signatures: number) => signatures * LAMPORTS_PER_SIGNATURE

/** A well-formed attestation (the program would reject it; only its shape matters here). */
function attestation(): Attestation {
  const kp = nacl.sign.keyPair()
  const message = new Uint8Array(116)
  return {
    pubkey: new PublicKey(kp.publicKey).toBase58(),
    message: Buffer.from(message).toString('base64'),
    signature: Buffer.from(nacl.sign.detached(message, kp.secretKey)).toString('base64'),
  }
}
const tap = (item = key()): TapResult => ({ item: item.toBase58(), chipHash: '11'.repeat(32), attestation: attestation() }) as TapResult

// the app's own builders, on a program that never reaches a network (these builders do not read the chain)
const program = new Program(JSON.parse(idlText), new AnchorProvider(new Connection('http://127.0.0.1:9'), { publicKey: key() } as never, {})) as unknown as HalisiProgram
const ixs = halisiIxs(program)

test('rent: account sizes match the IDL at their max lengths, and the rent formula gives the known on-chain values', async () => {
  const coder = new BorshAccountsCoder(JSON.parse(idlText) as never)
  const n = (v: number) => new BN(v)
  const bytes = (len: number) => Array.from({ length: len }, () => 7)
  const sizes = {
    Config: await coder.encode('Config', { admin: key(), tap_verifier: key(), payment_oracle: key(), usdc_mint: key(), max_attestation_age_slots: n(900), bump: 1 }),
    Issuer: await coder.encode('Issuer', { authority: key(), name: 'x'.repeat(32), approved: true, items: 3, bump: 1 }),
    Item: await coder.encode('Item', {
      chip_hash: bytes(32), issuer: key(), owner: key(), status: { Active: {} }, name: 'n'.repeat(40), category: 'c'.repeat(16), serial_hash: bytes(32),
      last_counter: 1, transfer_count: 2, registered_ts: n(3), stolen_ts: n(0), stolen_report_hash: bytes(32), bump: 1,
    }),
    TransferRecord: await coder.encode('TransferRecord', { item: key(), index: 1, from: key(), to: key(), kind: { SaleUsdc: {} }, price_usdc: n(1), price_kes: n(0), ts: n(1), slot: n(1), bump: 1 }),
    Sale: await coder.encode('Sale', { item: key(), seller: key(), price_usdc: n(1), price_kes: n(0), created_ts: n(1), bump: 1, window_secs: n(600), reserved_buyer: key() }),
    ReceiptUsed: await coder.encode('ReceiptUsed', { buyer: key(), sale_item: key(), bump: 1 }),
  }
  for (const [name, buf] of Object.entries(sizes)) assert.equal(ACCOUNT_SPACE[name as keyof typeof ACCOUNT_SPACE], buf.length, name)
  // the values getMinimumBalanceForRentExemption returns on mainnet and a local validator (the fixed rate)
  assert.equal(WALLET_RENT_LAMPORTS, 890_880)
  assert.equal(rentExemptLamports(TOKEN_ACCOUNT_SPACE), 2_039_280)
})

test('rent: the rate is read from the cluster: devnet (lower than the fixed rate) and a local validator', () => {
  // getMinimumBalanceForRentExemption on devnet (read 2026-11-29) for 0, 82 (Issuer), 137 (Sale), 142, 165 (token), 258 (Item) bytes
  const devnet = rentPerByte(650_240)
  assert.equal(devnet, 5080)
  for (const [space, lamports] of [[0, 650_240], [82, 1_066_800], [137, 1_346_200], [142, 1_371_600], [165, 1_488_440], [258, 1_960_880]])
    assert.equal(rentExemptLamports(space, devnet), lamports, `${space} bytes on devnet`)
  // the local validator on :8999 (and mainnet) answer 890880 for an empty account: the fixed rate
  assert.equal(rentPerByte(890_880), DEFAULT_RENT_PER_BYTE)
  // rounded up (stays an upper bound); an unusable answer falls back to the fixed rate
  assert.equal(rentPerByte(650_241), 5081)
  assert.equal(rentPerByte(Number.NaN), DEFAULT_RENT_PER_BYTE)
  assert.equal(rentPerByte(-1), DEFAULT_RENT_PER_BYTE)
})

test('rent: every program instruction is listed with the accounts its signer pays for and gets back (lib.rs)', () => {
  assert.deepEqual(Object.keys(RENT_EFFECTS).sort(), idl.instructions.map((i) => i.name).sort())
  const snake = (s: string) => s.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase())
  let seen = 0
  for (const chunk of programRs.split('#[derive(Accounts)]').slice(1)) {
    const name = snake(/pub struct (\w+)<'info>/.exec(chunk)![1])
    const signers = new Set([...chunk.matchAll(/pub (\w+): Signer<'info>/g)].map((m) => m[1]))
    const creates: string[] = []
    const refunds: string[] = []
    // each `#[account(...)] pub x: Account<'info, T>` (attributes never contain another "#[")
    for (const [, attrs, type] of chunk.matchAll(/#\[account\(((?:(?!#\[)[\s\S])*?)\)\]\s*pub \w+: (?:Box<)?Account<'info, (\w+)>/g)) {
      const payer = /\binit, payer = (\w+), space = 8 \+ (\w+)::INIT_SPACE/.exec(attrs)
      if (payer) {
        assert.ok(signers.has(payer[1]), `${name}: the payer of ${type} signs`)
        assert.equal(payer[2], type, `${name}: space of ${type}`)
        creates.push(type)
      }
      const to = /\bclose = (\w+)/.exec(attrs)?.[1]
      if (to && signers.has(to)) refunds.push(type)
    }
    assert.deepEqual([...RENT_EFFECTS[name].creates].sort(), creates.sort(), `${name} creates`)
    assert.deepEqual([...(RENT_EFFECTS[name].refunds ?? [])].sort(), refunds.sort(), `${name} refunds`)
    seen++
  }
  assert.equal(seen, idl.instructions.length)
  assert.deepEqual(RENT_EFFECTS.cancel_sale.refunds, ['Sale'], 'the parser saw the one refund')
})

test('txCost: the need of the real instructions the app sends', async () => {
  const me = key()
  const item = key()
  // register_issuer: one signature, the Issuer account, and the wallet stays rent-exempt
  assert.deepEqual(txCost(await ixs.registerIssuer(me, 'Shop')), { lamports: fee(1) + rent('Issuer') + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS, ifMissing: [] })
  // register_item (the virtual-chip demo): the tap's Ed25519 signature is charged too; Item + its first TransferRecord
  const reg = txCost(await ixs.registerItem(me, { tap: tap(item), name: 'Phone', category: 'phone', serial: '', owner: me }))
  assert.equal(reg.lamports, fee(2) + rent('Item') + rent('TransferRecord') + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  assert.equal(reg.lamports, 5_516_640)
  // list_for_sale: the Sale account
  const sale = { tap: tap(item), priceUsdc: 5_000_000n, priceKes: 0n, windowSecs: 600 }
  assert.equal(txCost(await ixs.listForSale(me, item, sale)).lamports, fee(2) + rent('Sale') + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  // relist = cancel_sale (refunds the Sale) then list_for_sale (creates it again): only the fees
  assert.equal(txCost(await ixs.relist(me, item, sale)).lamports, fee(2) + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  // fee-only actions still need the wallet to stay rent-exempt after the fee
  for (const list of [await ixs.cancelSale(me, item), await ixs.markRecovered(me, item), await ixs.reportStolen(me, item, ''), await ixs.approveIssuer(me, key(), true)])
    assert.equal(txCost(list).lamports, fee(1) + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  // extra signers are charged
  assert.equal(txCost(await ixs.markRecovered(me, item), 1).lamports, fee(2) + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
})

test("txCost at devnet's rent rate: a listing the wallet can pay is not refused (the fixed rate asked ~0.0008 SOL too much)", async () => {
  const me = key()
  const item = key()
  const sale = { tap: tap(item), priceUsdc: 5_000_000n, priceKes: 0n, windowSecs: 600 }
  // fee + devnet Sale rent + devnet wallet rent + margin
  const list = txCost(await ixs.listForSale(me, item, sale), 0, 5080)
  assert.equal(list.lamports, fee(2) + 1_346_200 + 650_240 + FEE_MARGIN_LAMPORTS)
  // a devnet wallet after an issuer and five chips from one top-up (the attack report's walk-through) holds 2,215,800
  const left = fakeChain({ balance: 2_215_800 })
  assert.equal(await ensureFunds(left.d, list), 'enough')
  assert.equal(left.calls.sponsor, 0)
  // the same wallet at the fixed rate would have been sent to the faucet
  assert.ok(txCost(await ixs.listForSale(me, item, sale)).lamports > 2_215_800)
  // fee-only actions: the devnet wallet's own (lower) rent exemption
  assert.equal(txCost(await ixs.cancelSale(me, item), 0, 5080).lamports, fee(1) + 650_240 + FEE_MARGIN_LAMPORTS)
})

test('actionCost (the check before a tap): the same need as txCost of what the action then sends, at any rent rate', async () => {
  const me = key()
  const item = key()
  const seller = key()
  const mint = key()
  const sale = { tap: tap(item), priceUsdc: 5_000_000n, priceKes: 0n, windowSecs: 600 }
  const sellerAta = getAssociatedTokenAddressSync(mint, seller, true, TOKEN_PROGRAM_ID)
  const sysvar = new PublicKey('Sysvar1nstructions1111111111111111111111111')
  // transfer_item exactly as lib/ixs.ts builds it (which reads the item's transfer count from the chain first)
  const transfer = [
    attestationIx(attestation()),
    await program.methods
      .transferItem(key())
      .accountsPartial({ owner: me, config: configPda(), item, sale: salePda(item), record: xferPda(item, 3), instructions: sysvar })
      .instruction(),
  ]
  const buy = [
    createAssociatedTokenAccountIdempotentInstruction(me, sellerAta, seller, mint, TOKEN_PROGRAM_ID),
    attestationIx(attestation()),
    await program.methods
      .buyWithUsdc(new BN(5_000_000))
      .accountsPartial({
        buyer: me, config: configPda(), item, sale: salePda(item), seller, usdcMint: mint, buyerUsdc: getAssociatedTokenAddressSync(mint, me, true, TOKEN_PROGRAM_ID),
        sellerUsdc: sellerAta, record: xferPda(item, 1), instructions: sysvar, tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction(),
  ]
  const mpesa = [
    attestationIx(attestation()),
    attestationIx(attestation()),
    await program.methods
      .completeMpesaSale(Array.from(new Uint8Array(32)))
      .accountsPartial({ buyer: me, config: configPda(), item, sale: salePda(item), seller, receipt: receiptPda(new Uint8Array(32)), record: xferPda(item, 1), instructions: sysvar })
      .instruction(),
  ]
  const real: Record<FeeAction, TransactionInstruction[]> = {
    register: await ixs.registerItem(me, { tap: tap(item), name: 'Phone', category: 'phone', serial: '', owner: me }),
    list: await ixs.listForSale(me, item, sale),
    relist: await ixs.relist(me, item, sale),
    transfer,
    usdc: buy,
    mpesa,
  }
  for (const perByte of [DEFAULT_RENT_PER_BYTE, 5080]) {
    for (const [action, list] of Object.entries(real) as [FeeAction, TransactionInstruction[]][]) {
      // the most the real transaction can need (the seller's USDC account counted as missing)
      assert.deepEqual(actionCost(action, perByte), { lamports: maxLamports(txCost(list, 0, perByte)), ifMissing: [] }, `${action} at ${perByte}`)
    }
  }
  // a relist is never more than a first listing: the Sell tap that picks the item checks the cheaper one
  assert.ok(actionCost('relist').lamports < actionCost('list').lamports)
})

test('txCost: purchases; the seller USDC account counts only when it is missing; actionCost agrees', async () => {
  const buyer = key()
  const seller = key()
  const item = key()
  const mint = key()
  const sellerAta = getAssociatedTokenAddressSync(mint, seller, true, TOKEN_PROGRAM_ID)
  // buy_with_usdc exactly as lib/ixs.ts builds it (which reads the chain first)
  const buy: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(buyer, sellerAta, seller, mint, TOKEN_PROGRAM_ID),
    attestationIx(attestation()),
    await program.methods
      .buyWithUsdc(new BN(5_000_000))
      .accountsPartial({
        buyer, config: configPda(), item, sale: salePda(item), seller, usdcMint: mint, buyerUsdc: getAssociatedTokenAddressSync(mint, buyer, true, TOKEN_PROGRAM_ID),
        sellerUsdc: sellerAta, record: xferPda(item, 1), instructions: new PublicKey('Sysvar1nstructions1111111111111111111111111'), tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction(),
  ]
  assert.equal(buy[0].programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID), true)
  const c = txCost(buy)
  assert.equal(c.lamports, fee(2) + rent('TransferRecord') + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  assert.equal(c.ifMissing.length, 1)
  assert.equal(c.ifMissing[0].address.equals(sellerAta), true)
  assert.equal(c.ifMissing[0].lamports, rentExemptLamports(TOKEN_ACCOUNT_SPACE))
  assert.equal(maxLamports(c), actionCost('usdc').lamports)
  // complete_mpesa_sale: the Buy tap and the payment attestation are both charged; ReceiptUsed + TransferRecord
  const pay = attestation()
  const mpesa = [
    attestationIx(attestation()),
    attestationIx(pay),
    await program.methods
      .completeMpesaSale(Array.from(new Uint8Array(32)))
      .accountsPartial({ buyer, config: configPda(), item, sale: salePda(item), seller, receipt: receiptPda(new Uint8Array(32)), record: xferPda(item, 1), instructions: new PublicKey('Sysvar1nstructions1111111111111111111111111') })
      .instruction(),
  ]
  assert.equal(txCost(mpesa).lamports, actionCost('mpesa').lamports)
  assert.equal(actionCost('mpesa').lamports, fee(3) + rent('ReceiptUsed') + rent('TransferRecord') + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
  // an Ed25519 instruction carrying two signatures is charged for two
  const two = Ed25519Program.createInstructionWithPublicKey({ publicKey: key().toBytes(), message: new Uint8Array(4), signature: new Uint8Array(64) })
  two.data[0] = 2
  assert.equal(txCost([two]).lamports, fee(3) + WALLET_RENT_LAMPORTS + FEE_MARGIN_LAMPORTS)
})

test('sponsor: one free top-up covers any single transaction, and a new issuer its registration plus a first chip', async () => {
  const { SPONSOR_LAMPORTS, SPONSOR_BELOW_LAMPORTS } = await import('../api/_lib/sponsor.js')
  assert.equal(SPONSOR_TOPUP_LAMPORTS, SPONSOR_LAMPORTS)
  const me = key()
  const issuer = txCost(await ixs.registerIssuer(me, 'Shop')).lamports
  const chip = txCost(await ixs.registerItem(me, { tap: tap(), name: 'Phone', category: 'phone', serial: '', owner: me })).lamports
  for (const need of [issuer, chip, ...(['register', 'list', 'relist', 'transfer', 'usdc', 'mpesa'] as const).map((a) => actionCost(a).lamports)]) {
    // a wallet short of a need holds less than 0.01 SOL, so the API never answers SPONSOR_NOT_NEEDED for it
    assert.ok(need < SPONSOR_BELOW_LAMPORTS, `${need} < ${SPONSOR_BELOW_LAMPORTS}`)
    assert.ok(need < SPONSOR_LAMPORTS)
  }
  // register issuer (pays its fee and the Issuer rent) and the wallet still holds a chip registration's need
  assert.ok(SPONSOR_LAMPORTS - fee(1) - rent('Issuer') >= chip)
})

const devnet: TopUpContext = { sponsorOffered: true, accountsEnabled: true, authenticated: true, profileWallet: 'W' }
test('fundingPlan: airdrop locally; on devnet the free top-up only for a logged-in profile wallet; otherwise why', () => {
  assert.deepEqual(fundingPlan('localnet', 'W', { ...devnet, sponsorOffered: false, authenticated: false }), { kind: 'airdrop' })
  assert.deepEqual(fundingPlan('devnet', 'W', devnet), { kind: 'sponsor' })
  const reason = (c: Partial<TopUpContext>) => {
    const p = fundingPlan('devnet', 'W', { ...devnet, ...c })
    return p.kind === 'refuse' ? p.reason : p.kind
  }
  assert.equal(reason({ sponsorOffered: false }), 'NO_SPONSOR')
  assert.equal(reason({ accountsEnabled: false, authenticated: false }), 'NO_SPONSOR')
  assert.equal(reason({ authenticated: false, profileWallet: undefined }), 'LOG_IN')
  assert.equal(reason({ profileWallet: null }), 'NO_PROFILE')
  assert.equal(reason({ profileWallet: undefined }), 'PROFILE_UNREADABLE')
  assert.equal(reason({ profileWallet: 'OTHER' }), 'OTHER_WALLET')
  // /api/health could not be read: the top-up is tried (its own answer says whether it is offered), not refused
  assert.equal(reason({ sponsorOffered: undefined }), 'sponsor')
})

test('topUpContextOf: a profile the session failed to load is read again, never taken for "no profile"', async () => {
  const health = { mode: { sponsor: true } }
  const session = (p: Partial<TopUpSources['session']>): TopUpSources['session'] => ({ enabled: true, authenticated: true, account: { wallet: 'W' }, accountError: null, ...p })
  const reads: string[] = []
  const reload = (r: { wallet: string } | null | undefined | Error) => async () => {
    reads.push('reload')
    if (r instanceof Error) throw r
    return r
  }
  const plan = async (src: TopUpSources) => {
    const p = fundingPlan('devnet', 'W', await topUpContextOf(src))
    return p.kind === 'refuse' ? p.reason : p.kind
  }
  // the attack report's case: GET op=me failed once (PrivyAuth's load: account null + accountError) and fails again
  assert.equal(await plan({ health, session: session({ account: null, accountError: 'The database is not reachable' }), reload: reload(undefined) }), 'PROFILE_UNREADABLE')
  assert.equal(await plan({ health, session: session({ account: null, accountError: 'x' }), reload: reload(new Error('offline')) }), 'PROFILE_UNREADABLE')
  // ... and now answers: the profile it has, or the API's own "none"
  assert.equal(await plan({ health, session: session({ account: null, accountError: 'x' }), reload: reload({ wallet: 'W' }) }), 'sponsor')
  assert.equal(await plan({ health, session: session({ account: null, accountError: 'x' }), reload: reload(null) }), 'NO_PROFILE')
  // still loading right after the login: read once
  assert.equal(await plan({ health, session: session({ account: undefined }), reload: reload({ wallet: 'W' }) }), 'sponsor')
  // known: no extra read (a saved profile, or the API said there is none)
  reads.length = 0
  assert.equal(await plan({ health, session: session({}), reload: reload(undefined) }), 'sponsor')
  assert.equal(await plan({ health, session: session({ account: null }), reload: reload(undefined) }), 'NO_PROFILE')
  // logged out: log in first, nothing read
  assert.equal(await plan({ health, session: session({ authenticated: false, account: undefined }), reload: reload({ wallet: 'W' }) }), 'LOG_IN')
  assert.deepEqual(reads, [])
  // health unknown: tried; health says no: refused
  assert.equal((await topUpContextOf({ health: null, session: session({}), reload: reload(undefined) })).sponsorOffered, undefined)
  assert.equal((await topUpContextOf({ health: { mode: { sponsor: false } }, session: session({}), reload: reload(undefined) })).sponsorOffered, false)
})

/** A wallet on a fake chain: the top-up lands after `lag` balance reads. */
function fakeChain(o: {
  balance: number
  cluster?: 'devnet' | 'localnet'
  ctx?: Partial<TopUpContext>
  sponsor?: () => Promise<unknown>
  exists?: boolean[]
  lag?: number
  arrives?: boolean
  used?: Set<string>
}) {
  const calls = { balance: 0, sponsor: 0, airdrop: [] as number[], ctx: 0, exists: 0, notes: [] as (string | null)[], sleeps: 0 }
  let balance = o.balance
  let incoming = 0
  let lag = 0
  const land = () => {
    if (incoming && lag-- <= 0) {
      balance += incoming
      incoming = 0
    }
  }
  const d: FundingDeps = {
    wallet: 'W'.repeat(44),
    cluster: o.cluster ?? 'devnet',
    balance: async () => {
      calls.balance++
      land()
      return balance
    },
    exists: async (keys) => {
      calls.exists++
      return o.exists ?? keys.map(() => false)
    },
    airdrop: async (l) => {
      calls.airdrop.push(l)
      incoming = l
      lag = o.lag ?? 0
    },
    sponsor: async () => {
      calls.sponsor++
      if (o.sponsor) return o.sponsor()
      if (o.arrives !== false) {
        incoming = SPONSOR_TOPUP_LAMPORTS
        lag = o.lag ?? 0
      }
    },
    topUpContext: async () => {
      calls.ctx++
      return { ...devnet, profileWallet: 'W'.repeat(44), ...o.ctx }
    },
    usedTopUps: o.used ?? new Set(),
    note: (n) => calls.notes.push(n),
    sleep: async () => {
      calls.sleeps++
    },
  }
  return { d, calls, balance: () => balance }
}
const need = (lamports: number): TxCost => ({ lamports, ifMissing: [] })

test('ensureFunds: a wallet that holds enough is left alone (one balance read, no top-up, no note)', async () => {
  const { d, calls } = fakeChain({ balance: 5_000_000 })
  assert.equal(await ensureFunds(d, need(5_000_000)), 'enough')
  assert.deepEqual(calls, { balance: 1, sponsor: 0, airdrop: [], ctx: 0, exists: 0, notes: [], sleeps: 0 })
})

test('ensureFunds: devnet, 0 SOL: one free top-up, a note while it comes, then the transaction goes on', async () => {
  const { d, calls, balance } = fakeChain({ balance: 0, lag: 2 })
  assert.equal(await ensureFunds(d, need(5_516_640)), 'funded')
  assert.equal(calls.sponsor, 1)
  assert.equal(balance(), SPONSOR_TOPUP_LAMPORTS)
  assert.equal(calls.notes.length, 2)
  assert.match(calls.notes[0]!, /^Your new wallet has no SOL for network fees yet\. TagiFi is sending it 0\.02 devnet SOL \(once\)…$/)
  assert.equal(calls.notes[1], null, 'the note is cleared')
  // checked again before the next transaction: enough now, nothing is sent twice
  assert.equal(await ensureFunds(d, need(5_516_640)), 'enough')
  assert.equal(calls.sponsor, 1)
})

test('ensureFunds: localnet airdrops (at least the need) without asking the API', async () => {
  const { d, calls } = fakeChain({ balance: 0, cluster: 'localnet' })
  assert.equal(await ensureFunds(d, need(5_516_640)), 'funded')
  assert.deepEqual(calls.airdrop, [1_000_000_000])
  assert.equal(calls.ctx, 0)
  assert.equal(calls.sponsor, 0)
  assert.match(calls.notes[0]!, /local validator/)
})

test('ensureFunds: an idempotent account that exists already is not counted', async () => {
  const cost: TxCost = { lamports: 2_830_080, ifMissing: [{ address: key(), lamports: 2_039_280 }] }
  const have = fakeChain({ balance: 3_000_000, exists: [true] })
  assert.equal(await ensureFunds(have.d, cost), 'enough')
  assert.equal(have.calls.sponsor, 0)
  const missing = fakeChain({ balance: 3_000_000, exists: [false] })
  assert.equal(await ensureFunds(missing.d, cost), 'funded')
  assert.equal(missing.calls.sponsor, 1)
  // enough even for the missing account: no existence check at all
  const rich = fakeChain({ balance: 5_000_000 })
  assert.equal(await ensureFunds(rich.d, cost), 'enough')
  assert.equal(rich.calls.exists, 0)
})

test('ensureFunds: when the top-up is not possible, a FeeError that says what to do (and no API call)', async () => {
  const cases: [Partial<TopUpContext>, string, RegExp][] = [
    [{ profileWallet: null }, 'NO_PROFILE', /Save your name and phone once on the Account page \(#\/account\)/],
    [{ sponsorOffered: false }, 'NO_SPONSOR', /Get devnet SOL at faucet\.solana\.com/],
    [{ authenticated: false, profileWallet: undefined }, 'LOG_IN', /Log in to TagiFi \(top right\) and save your profile to get it free, or get devnet SOL at faucet\.solana\.com/],
    [{ profileWallet: 'P'.repeat(44) }, 'OTHER_WALLET', /only to the wallet in your profile \(PPPP…PPPP\): switch to it in the wallet menu, or get devnet SOL/],
    [{ profileWallet: undefined }, 'PROFILE_UNREADABLE', /could not read your profile just now/],
  ]
  for (const [ctx, reason, text] of cases) {
    const { d, calls } = fakeChain({ balance: 0, ctx })
    const e = await ensureFunds(d, need(2_407_480)).then(() => null, (x: unknown) => x)
    assert.ok(e instanceof FeeError, reason)
    assert.equal(e.reason, reason)
    assert.equal(e instanceof NeedProfileError, reason === 'NO_PROFILE')
    assert.match(friendlyError(e), text)
    assert.equal(calls.sponsor, 0)
    assert.deepEqual(calls.notes, [], 'no progress note for a refusal')
  }
  const { d } = fakeChain({ balance: 0, ctx: { sponsorOffered: false } })
  const e = await ensureFunds(d, need(2_407_480)).then(() => null, (x: unknown) => x)
  assert.ok(e instanceof FeeError)
  assert.match(e.message, /^Your wallet \(WWWW…WWWW\) needs about 0\.0024 SOL for this transaction \(network fee and rent\) and has 0 SOL\./)
})

test('funding copy: a missing profile says what the wallet holds; a build without the account menu is not told to use it', async () => {
  // a wallet that holds some SOL (not enough) is not called new or empty
  const some = fakeChain({ balance: 1_200_000, ctx: { profileWallet: null } })
  const e = await ensureFunds(some.d, need(5_516_640)).then(() => null, (x: unknown) => x)
  assert.ok(e instanceof NeedProfileError)
  assert.match(e.message, /^Your wallet \(WWWW…WWWW\) needs about 0\.0055 SOL for this transaction \(network fee and rent\) and has 0\.0012 SOL\. Save your name and phone once on the Account page \(#\/account\)/)
  assert.doesNotMatch(e.message, /new wallet|no SOL/)
  assert.doesNotMatch(new NeedProfileError().message, /new wallet|no SOL/)
  // a devnet build without Privy: no TagiFi accounts, so no free top-up and no account menu with the faucet link
  const plain = fakeChain({ balance: 0, ctx: { accountsEnabled: false, authenticated: false, profileWallet: undefined } })
  const p = await ensureFunds(plain.d, need(2_407_480)).then(() => null, (x: unknown) => x)
  assert.ok(p instanceof FeeError && p.reason === 'NO_SPONSOR')
  assert.match(p.message, /SOL\. Get devnet SOL at faucet\.solana\.com, then try again\.$/)
  assert.doesNotMatch(p.message, /wallet menu/)
  // where to get SOL by hand, per build
  assert.equal(solHelp({ cluster: 'devnet', walletMenu: true }), 'Get devnet SOL at faucet.solana.com (also "Get devnet SOL" in the wallet menu, top right), then try again.')
  assert.equal(solHelp({ cluster: 'devnet', walletMenu: false }), 'Get devnet SOL at faucet.solana.com, then try again.')
  assert.equal(solHelp({ cluster: 'localnet', walletMenu: true }), 'Use "Get test SOL" in the wallet menu (top right), then try again.')
  assert.match(solHelp({ cluster: 'localnet', walletMenu: false }), /solana airdrop/)
  assert.match(fundingError('LOG_IN', { wallet: 'W'.repeat(44), balance: 0, need: 1, cluster: 'localnet', walletMenu: true }).message, /, or use "Get test SOL" in the wallet menu/)
})

test('ensureFunds: the API refuses the top-up: used once already, no profile, switched off, or SOL arrived meanwhile', async () => {
  const refused = async (code: string) => {
    const c = fakeChain({ balance: 1_000_000, sponsor: async () => Promise.reject(new ApiError(code, 'x')) })
    return { e: await ensureFunds(c.d, need(5_516_640)).then(() => null, (x: unknown) => x), calls: c.calls }
  }
  const used = await refused('SPONSOR_USED')
  assert.ok(used.e instanceof FeeError && used.e.reason === 'SPONSOR_USED')
  assert.match(friendlyError(used.e), /already received its one free SOL top-up\. Get devnet SOL at faucet\.solana\.com/)
  assert.equal(used.calls.notes.at(-1), null, 'the note is cleared on failure too')
  assert.match(used.calls.notes[0]!, /^Your wallet is low on SOL for network fees\./)
  // it may still be on its way (another tab): waited for before the faucet advice
  assert.match(used.calls.notes[1]!, /Checking whether its free SOL top-up has arrived/)
  assert.equal(used.calls.sleeps, USED_WAIT.tries)
  const noProfile = await refused('NO_ACCOUNT')
  assert.ok(noProfile.e instanceof NeedProfileError)
  const off = await refused('SPONSOR_DISABLED')
  assert.ok(off.e instanceof FeeError && off.e.reason === 'NO_SPONSOR')
  // an API error that is not about the top-up keeps its own text
  const other = await refused('BAD_TOKEN')
  assert.ok(other.e instanceof ApiError && other.e.code === 'BAD_TOKEN')
  // SPONSOR_NOT_NEEDED: another top-up landed meanwhile; wait for it like for ours
  let reads = 0
  const meanwhile = fakeChain({ balance: 0, sponsor: async () => Promise.reject(new ApiError('SPONSOR_NOT_NEEDED', 'x')) })
  meanwhile.d.balance = async () => (reads++ === 0 ? 0 : 20_000_000)
  assert.equal(await ensureFunds(meanwhile.d, need(5_516_640)), 'funded')
})

test('ensureFunds: the API cannot send just now (its limits, a failed transfer, unreachable): try later or the faucet, not "Wait a minute"', async () => {
  for (const code of ['RATE_LIMITED', 'SPONSOR_FAILED', 'NETWORK', 'BAD_RESPONSE', 'RPC_UNAVAILABLE', 'STORE_REQUIRED', 'INTERNAL']) {
    const c = fakeChain({ balance: 0, sponsor: async () => Promise.reject(new ApiError(code, 'Too many requests. Wait a minute and try again.')) })
    const e = await ensureFunds(c.d, need(5_516_640)).then(() => null, (x: unknown) => x)
    assert.ok(e instanceof FeeError && e.reason === 'SPONSOR_BUSY', code)
    assert.ok(e.cause instanceof ApiError && e.cause.code === code, 'the API error is kept as the cause')
    assert.match(friendlyError(e), /TagiFi cannot send free SOL just now .* Try again later, or get devnet SOL at faucet\.solana\.com/, code)
    assert.doesNotMatch(friendlyError(e), /Wait a minute/)
    assert.equal(c.calls.sponsor, 1)
    assert.equal(c.d.usedTopUps.size, 0, 'nothing was sent: the next try asks again')
  }
})

test('ensureFunds: the one free top-up is asked for once per page; retries after SPONSOR_USED never reach the API (its limits)', async () => {
  // the attack report's sequence: a wallet whose top-up is used holds 0.004 SOL; register_item needs 0.0055
  const used = new Set<string>()
  const c = fakeChain({ balance: 4_000_000, used, sponsor: async () => Promise.reject(new ApiError('SPONSOR_USED', 'x')) })
  for (let i = 0; i < 4; i++) {
    const e = await ensureFunds(c.d, need(5_516_640)).then(() => null, (x: unknown) => x)
    assert.ok(e instanceof FeeError && e.reason === 'SPONSOR_USED', `try ${i + 1}`)
    assert.match(e.message, /Get devnet SOL at faucet\.solana\.com/)
  }
  assert.equal(c.calls.sponsor, 1, 'one ask, then the answer is remembered')
  assert.equal(c.calls.sleeps, USED_WAIT.tries, 'only the first try waits for a top-up on its way')
  assert.deepEqual(used, new Set([c.d.wallet]))
  // a top-up this page sent and saw arrive is remembered too: once it is spent, the next shortfall says so at once
  const shared = new Set<string>()
  const first = fakeChain({ balance: 0, used: shared })
  assert.equal(await ensureFunds(first.d, need(5_516_640)), 'funded')
  assert.deepEqual(shared, new Set([first.d.wallet]))
  const later = fakeChain({ balance: 1_000_000, used: shared })
  const e = await ensureFunds(later.d, need(5_516_640)).then(() => null, (x: unknown) => x)
  assert.ok(e instanceof FeeError && e.reason === 'SPONSOR_USED')
  assert.equal(later.calls.sponsor, 0)
  assert.deepEqual(later.calls.notes, [], 'no progress note for an answer known already')
  // a wallet with enough is still left alone, remembered or not
  const rich = fakeChain({ balance: 9_000_000, used: shared })
  assert.equal(await ensureFunds(rich.d, need(5_516_640)), 'enough')
  // a top-up that was sent but did not show is not remembered: the next try asks, hears SPONSOR_USED and waits again
  const slow = fakeChain({ balance: 0, arrives: false })
  await assert.rejects(ensureFunds(slow.d, need(5_516_640)), (x: unknown) => x instanceof FeeError && x.reason === 'NOT_ARRIVED')
  assert.equal(slow.d.usedTopUps.size, 0)
  // localnet airdrops are never remembered (there is no once)
  const local = fakeChain({ balance: 0, cluster: 'localnet' })
  assert.equal(await ensureFunds(local.d, need(5_516_640)), 'funded')
  assert.equal(local.d.usedTopUps.size, 0)
})

test("ensureFunds: SPONSOR_USED while another tab's top-up is still on its way waits for it instead of sending the user to the faucet", async () => {
  // the API claims the once-keys before the transfer confirms, so a second ask (tab B) gets SPONSOR_USED, not NOT_NEEDED
  let reads = 0
  const c = fakeChain({ balance: 0, sponsor: async () => Promise.reject(new ApiError('SPONSOR_USED', 'x')) })
  c.d.balance = async () => (++reads <= 3 ? 0 : SPONSOR_TOPUP_LAMPORTS)
  assert.equal(await ensureFunds(c.d, need(5_516_640)), 'funded')
  assert.equal(c.calls.sponsor, 1)
  assert.equal(c.calls.notes.at(-1), null)
  assert.equal(c.d.usedTopUps.has(c.d.wallet), true, 'the top-up is gone now (it arrived), so it is not asked for again')
})

test('ensureFunds: a top-up that never shows ends with "not arrived yet" after the wait', async () => {
  const { d, calls } = fakeChain({ balance: 0, arrives: false })
  const e = await ensureFunds(d, need(5_516_640)).then(() => null, (x: unknown) => x)
  assert.ok(e instanceof FeeError && e.reason === 'NOT_ARRIVED')
  assert.equal(calls.sleeps, FUNDING_WAIT.tries)
  assert.equal(calls.sponsor, 1)
})

test('oneAtATime: two transactions started together by one wallet use the one top-up once', async () => {
  const queue = oneAtATime()
  const { d, calls } = fakeChain({ balance: 0, lag: 3 })
  const results = await Promise.all([queue('W', () => ensureFunds(d, need(5_516_640))), queue('W', () => ensureFunds(d, need(2_407_480)))])
  assert.deepEqual(results, ['funded', 'enough'])
  assert.equal(calls.sponsor, 1)
  // a failed run does not block the next one; other wallets do not wait
  const order: string[] = []
  const failing = queue('X', async () => {
    order.push('x1')
    throw new Error('boom')
  })
  const next = queue('X', async () => order.push('x2'))
  const other = queue('Y', async () => order.push('y1'))
  await assert.rejects(failing, /boom/)
  await next
  await other
  assert.deepEqual(order.sort(), ['x1', 'x2', 'y1'])
  assert.ok(order.indexOf('x1') < order.indexOf('x2'))
})

test('friendlyError: a wallet that does not exist yet (AccountNotFound) gets plain words, never the raw simulation error', () => {
  const sim = new TxError('Transaction would fail: "AccountNotFound"', [])
  assert.equal(friendlyError(sim), NO_SOL_TEXT)
  assert.match(NO_SOL_TEXT, /^Your wallet has no SOL for network fees yet\. Get devnet SOL at faucet\.solana\.com \(also "Get devnet SOL" in the wallet menu, top right\), then try again\.$/)
  assert.equal(friendlyError(new Error('Attempt to debit an account but found no record of a prior credit.')), NO_SOL_TEXT)
  // the business pages say the same (their bizError no longer has its own AccountNotFound text)
  assert.match(readFileSync(new URL('../src/components/biz/problems.ts', import.meta.url), 'utf8'), /export function bizError\(e: unknown\): string \{\n {2}return friendlyError\(e\)\n\}/)
  assert.match(friendlyError(new TxError('Transaction would fail: {"InsufficientFundsForRent":{"account_index":0}}')), /^Your wallet does not have enough SOL for this transaction/)
  // the balance dropped between the check and the simulation (another tab spent it): plain words too
  assert.equal(friendlyError(new TxError('Transaction would fail: "InsufficientFundsForFee"')), LOW_SOL_TEXT)
  assert.equal(friendlyError(new Error('Transaction simulation failed: insufficient funds for fee')), LOW_SOL_TEXT)
  // the program missing from this RPC (a setup problem) is not a wallet without SOL
  const noProgram = friendlyError(new TxError('Transaction would fail: "ProgramAccountNotFound"'))
  assert.notEqual(noProgram, NO_SOL_TEXT)
  assert.match(noProgram, /ProgramAccountNotFound/)
  assert.notEqual(friendlyError(new TxError('Transaction would fail: "InvalidProgramForExecution"')), NO_SOL_TEXT)
  // a FeeError is shown as written; program errors keep their names
  const fe = fundingError('SPONSOR_USED', { wallet: 'W'.repeat(44), balance: 100_000, need: 5_516_640 })
  assert.equal(friendlyError(fe), fe.message)
  assert.match(friendlyError(new TxError('Transaction would fail', ['Program log: AnchorError ... Error Code: NotOwner. Error Number: 6003.'])), /^NotOwner: /)
})

test('wiring: every user-signed transaction goes through useSendTx, which gets the SOL before it simulates; the buy flow checks once early', () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  const walk = (dir: URL): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, dir)) : /\.tsx?$/.test(e.name) ? [new URL(e.name, dir).pathname] : []))
  const root = new URL('../src/', import.meta.url)
  // the only places that hand a transaction to a wallet: useSendTx, and the Privy bridge that is the wallet
  const senders = walk(root)
    .filter((f) => /\bsendTransaction\(|\bsimulateTransaction\(/.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(root.pathname.length))
  assert.deepEqual(senders.sort(), ['hooks/useSendTx.ts'])
  const send = src('hooks/useSendTx.ts')
  assert.ok(send.indexOf('await ensureFees((rentPerByte) => txCost(ixs, signers.length, rentPerByte))') > 0)
  assert.ok(send.indexOf('await ensureFees(') < send.indexOf('simulateTransaction('), 'top-up before the simulation')
  assert.match(src('hooks/useActions.ts'), /const sig = await sendTx\(await build\(need\(\)\)\)/)
  const buy = src('components/BuyFlow.tsx')
  assert.match(buy, /await ensureFees\(\(rentPerByte\) => actionCost\(m, rentPerByte\)\)/)
  assert.match(buy, /e instanceof NeedProfileError/, 'the short profile form path stays')
  assert.doesNotMatch(buy, /FEE_RESERVE|apiSponsor|requestAirdrop/, 'no second top-up of its own')
  // the progress note is shown app-wide (top), and inline by the buy flow while it works
  assert.match(src('providers/AppProviders.tsx'), /<FeeNotice \/>/)
  assert.match(buy, /useFeeNote\(\{ inline: !!busy \}\)/)
  // the free top-up is asked for in one place only (the business page's own "Get devnet SOL" button raced it)
  const sponsorCallers = walk(root)
    .filter((f) => /\bapiSponsor\b/.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(root.pathname.length))
  assert.deepEqual(sponsorCallers.sort(), ['hooks/useFeeGuard.ts', 'lib/api.ts'])
})

test('wiring: a tap-gated action gets its SOL before the tap is spent (TapDialog fees), so a refused top-up never costs a tap', () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  const dialog = src('components/TapDialog.tsx')
  const verify = dialog.slice(dialog.indexOf('const verify = async'), dialog.indexOf('const verifyRef'))
  assert.match(verify, /if \(fees\) await ensureFees\(\(rentPerByte\) => actionCost\(fees, rentPerByte\)\)/)
  assert.ok(verify.indexOf('ensureFees(') < verify.indexOf('apiTap('), 'SOL before /api/tap claims the tap')
  // the error shows in the dialog with the profile link (errorNotice), as a warning for a funding problem
  assert.match(verify, /setErrorState\(\{ text: errorNotice\(e\), severity: errorSeverity\(e\) \}\)/)
  // every tap dialog says what its tap is for; the buy flow checks before it opens its dialog (prepared)
  const expected: Record<string, string[]> = {
    'pages/IssuerPage.tsx': ['fees="register"'],
    'components/biz/RegisterOneChip.tsx': ['fees="register"'],
    'components/biz/BatchRegister.tsx': ['fees="register"'],
    'pages/SellPage.tsx': ["fees={sale ? 'relist' : 'list'}", 'fees="relist"'],
    'pages/ItemsPage.tsx': ['fees="transfer"'],
    'components/BuyFlow.tsx': [''],
  }
  const walk = (dir: URL): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, dir)) : /\.tsx$/.test(e.name) ? [new URL(e.name, dir).pathname] : []))
  const root = new URL('../src/', import.meta.url)
  const users = walk(root)
    .filter((f) => /<TapDialog\b/.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(root.pathname.length))
  assert.deepEqual(users.sort(), Object.keys(expected).sort(), 'a new tap dialog must say which transaction it is for')
  for (const [file, fees] of Object.entries(expected)) {
    const blocks = [...src(file).matchAll(/<TapDialog\b[\s\S]*?\/>/g)].map((m) => m[0])
    assert.equal(blocks.length, fees.length, file)
    blocks.forEach((b, i) => {
      if (fees[i]) assert.ok(b.includes(fees[i]), `${file}: ${fees[i]}`)
      else assert.doesNotMatch(b, /\bfees=/, `${file}: checked before the dialog opens`)
    })
  }
  assert.match(src('components/BuyFlow.tsx'), /prepared\('usdc', \(\) => void buyer\.withTap\(payUsdc\)\)/)
})

test('wiring: the short profile form never replaces a profile it could not see (it reads the profile again first)', () => {
  const quick = readFileSync(new URL('../src/components/buy/QuickProfile.tsx', import.meta.url), 'utf8')
  const save = quick.slice(quick.indexOf('const save = async'), quick.indexOf('return ('))
  assert.ok(save.indexOf('await reloadAccount()') >= 0 && save.indexOf('await reloadAccount()') < save.indexOf('saveProfile('))
  assert.match(save, /if \(current === undefined\) throw new Error\(/)
  assert.match(save, /if \(current === null\)\s+setAccount\(await saveProfile\(\{ existing: null/)
  // and the top-up check reads a failed profile again instead of calling it "no profile" (topUpContextOf)
  assert.match(readFileSync(new URL('../src/hooks/useFeeGuard.ts', import.meta.url), 'utf8'), /topUpContext: async \(\) => topUpContextOf\(\{ health: await loadHealth\(\), session: getSession\(\), reload: reloadAccount \}\)/)
})
