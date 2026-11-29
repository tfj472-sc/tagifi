import * as anchorCore from '@anchor-lang/core'
import { PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js'
import type { TransactionInstruction } from '@solana/web3.js'
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { attestationIx, receiptHashOf } from './attest'
import type { Attestation, TapResult } from './api'
import { configPda, issuerPda, programDataPda, receiptPda, salePda, xferPda } from './pdas'
import type { HalisiProgram } from './program'
import { sha256Text } from './sha256'

// The browser build gets Anchor's ESM entry; Node (the e2e test) gets its CommonJS entry, whose BN export
// Node cannot detect statically, so read it off the namespace (or its default export).
const BN: typeof anchorCore.BN = anchorCore.BN ?? (Reflect.get(anchorCore, 'default') as typeof anchorCore).BN

const hexToBytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16))
const optHash = (s: string) => (s.trim() ? sha256Text(s.trim()) : new Uint8Array(32))
type Tap = Pick<TapResult, 'item' | 'chipHash' | 'attestation'>

/**
 * What list_for_sale needs. `tap` is the seller's fresh Sell tap of the item (POST /api/tap with action 'Sell' and
 * actor = the owner): the program requires it in the same transaction and consumes its counter. `windowSecs` is
 * SALE_WINDOW_SECS (in person) or DELIVERY_WINDOW_SECS (delivery, paid on handover); see lib/sale.ts SALE_WINDOWS.
 * `reservedBuyer` lets only that wallet pay (omit or null: anyone).
 */
export interface SaleArgs {
  tap: Pick<TapResult, 'attestation'>
  priceUsdc: bigint
  priceKes: bigint
  windowSecs: number
  reservedBuyer?: PublicKey | null
}
export interface ConfigArgs {
  tapVerifier: PublicKey
  paymentOracle: PublicKey
  usdcMint: PublicKey
  maxAge: number
}

/**
 * Instruction lists for every Halisi action, exactly as the app sends them (attestations first, then the
 * program instruction). Shared by the React hooks and the local end-to-end test.
 */
export function halisiIxs(program: HalisiProgram) {
  const connection = program.provider.connection
  const freshItem = (item: PublicKey) => program.account.item.fetch(item)
  /** The list_for_sale instruction alone (its Sell tap must come earlier in the transaction). */
  const listIx = (owner: PublicKey, itemKey: PublicKey, a: SaleArgs) =>
    program.methods
      .listForSale(new BN(a.priceUsdc.toString()), new BN(a.priceKes.toString()), new BN(a.windowSecs), a.reservedBuyer ?? PublicKey.default)
      .accountsPartial({ owner, config: configPda(), item: itemKey, sale: salePda(itemKey), instructions: SYSVAR_INSTRUCTIONS_PUBKEY })
      .instruction()
  const listForSale = async (owner: PublicKey, itemKey: PublicKey, a: SaleArgs): Promise<TransactionInstruction[]> => [
    attestationIx(a.tap.attestation),
    await listIx(owner, itemKey, a),
  ]
  const cancelSale = async (seller: PublicKey, itemKey: PublicKey) => [
    await program.methods.cancelSale().accountsPartial({ seller, sale: salePda(itemKey) }).instruction(),
  ]

  return {
    /** admin must be the program's upgrade authority (the deployer). */
    initConfig: async (admin: PublicKey, a: ConfigArgs): Promise<TransactionInstruction[]> => [
      await program.methods
        .initConfig(a.tapVerifier, a.paymentOracle, a.usdcMint, new BN(a.maxAge))
        .accountsPartial({ admin, config: configPda(), programData: programDataPda() })
        .instruction(),
    ],

    /** Admin-only key rotation; newAdmin must also sign (pass the admin itself to keep it). */
    updateConfig: async (admin: PublicKey, newAdmin: PublicKey, a: ConfigArgs): Promise<TransactionInstruction[]> => [
      await program.methods
        .updateConfig(a.tapVerifier, a.paymentOracle, a.usdcMint, new BN(a.maxAge))
        .accountsPartial({ admin, newAdmin, config: configPda() })
        .instruction(),
    ],

    registerIssuer: async (authority: PublicKey, name: string) => [
      await program.methods.registerIssuer(name).accountsPartial({ authority, issuer: issuerPda(authority) }).instruction(),
    ],

    approveIssuer: async (admin: PublicKey, authority: PublicKey, approved: boolean) => [
      await program.methods.approveIssuer(approved).accountsPartial({ admin, config: configPda(), issuer: issuerPda(authority) }).instruction(),
    ],

    /** serial empty -> all-zero serial_hash. */
    registerItem: async (authority: PublicKey, a: { tap: Tap; name: string; category: string; serial: string; owner: PublicKey }) => {
      const item = new PublicKey(a.tap.item)
      const ix = await program.methods
        .registerItem(Array.from(hexToBytes(a.tap.chipHash)), a.name, a.category, Array.from(optHash(a.serial)), a.owner)
        .accountsPartial({
          authority,
          config: configPda(),
          issuer: issuerPda(authority),
          item,
          record: xferPda(item, 0),
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction()
      return [attestationIx(a.tap.attestation), ix]
    },

    transferItem: async (owner: PublicKey, itemKey: PublicKey, newOwner: PublicKey, tap: Tap) => {
      const it = await freshItem(itemKey)
      const ix = await program.methods
        .transferItem(newOwner)
        .accountsPartial({
          owner,
          config: configPda(),
          item: itemKey,
          sale: salePda(itemKey),
          record: xferPda(itemKey, it.transferCount),
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction()
      return [attestationIx(tap.attestation), ix]
    },

    /** policeRef empty -> all-zero report hash. */
    reportStolen: async (owner: PublicKey, itemKey: PublicKey, policeRef: string) => [
      await program.methods
        .reportStolen(Array.from(optHash(policeRef)))
        .accountsPartial({ owner, item: itemKey, sale: salePda(itemKey) })
        .instruction(),
    ],

    markRecovered: async (owner: PublicKey, itemKey: PublicKey) => [
      await program.methods.markRecovered().accountsPartial({ owner, item: itemKey }).instruction(),
    ],

    /**
     * The seller arms a sale: [Sell tap attestation, list_for_sale]. Opens the tap-to-pay window of `a.windowSecs`
     * (lib/sale.ts) for `a.reservedBuyer` (or anyone).
     */
    listForSale,

    cancelSale,

    /**
     * Reopens a listing (e.g. after its tap-to-pay window closed, or with a new price, window or buyer):
     * [fresh Sell tap attestation, cancel_sale, list_for_sale] in ONE transaction, which closes the Sale PDA and
     * creates it again with a new created_ts and these terms.
     */
    relist: async (owner: PublicKey, itemKey: PublicKey, a: SaleArgs): Promise<TransactionInstruction[]> => [
      attestationIx(a.tap.attestation),
      ...(await cancelSale(owner, itemKey)),
      await listIx(owner, itemKey, a),
    ],

    /**
     * Creates the seller's USDC account if needed; the buyer must already hold USDC. `expectedPriceUsdc` is the price
     * shown to the buyer: the program refuses the purchase if the listing changed in the meantime.
     */
    buyWithUsdc: async (buyer: PublicKey, itemKey: PublicKey, tap: Tap, usdcMint: PublicKey, expectedPriceUsdc: bigint) => {
      const it = await freshItem(itemKey)
      // Classic SPL Token or Token-2022: whichever program owns the configured mint.
      const mintInfo = await connection.getAccountInfo(usdcMint)
      if (!mintInfo) throw new Error('The configured USDC mint does not exist on this cluster')
      const tokenProgram = mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID
      const buyerAta = getAssociatedTokenAddressSync(usdcMint, buyer, true, tokenProgram)
      const sellerAta = getAssociatedTokenAddressSync(usdcMint, it.owner, true, tokenProgram)
      if (!(await connection.getAccountInfo(buyerAta)))
        throw new Error(`This wallet holds no USDC (no token account for mint ${usdcMint.toBase58().slice(0, 8)}…). Get devnet USDC first.`)
      const ix = await program.methods
        .buyWithUsdc(new BN(expectedPriceUsdc.toString()))
        .accountsPartial({
          buyer,
          config: configPda(),
          item: itemKey,
          sale: salePda(itemKey),
          seller: it.owner,
          usdcMint,
          buyerUsdc: buyerAta,
          sellerUsdc: sellerAta,
          record: xferPda(itemKey, it.transferCount),
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
          tokenProgram,
        })
        .instruction()
      return [createAssociatedTokenAccountIdempotentInstruction(buyer, sellerAta, it.owner, usdcMint, tokenProgram), attestationIx(tap.attestation), ix]
    },

    completeMpesaSale: async (buyer: PublicKey, itemKey: PublicKey, tap: Tap, pay: Attestation) => {
      const it = await freshItem(itemKey)
      const receiptHash = receiptHashOf(pay)
      const ix = await program.methods
        .completeMpesaSale(Array.from(receiptHash))
        .accountsPartial({
          buyer,
          config: configPda(),
          item: itemKey,
          sale: salePda(itemKey),
          seller: it.owner,
          receipt: receiptPda(receiptHash),
          record: xferPda(itemKey, it.transferCount),
          instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .instruction()
      return [attestationIx(tap.attestation), attestationIx(pay), ix]
    },
  }
}

export type HalisiIxs = ReturnType<typeof halisiIxs>
