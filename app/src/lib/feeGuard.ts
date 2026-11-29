import { Ed25519Program } from '@solana/web3.js'
import type { PublicKey, TransactionInstruction } from '@solana/web3.js'
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token'
import idl from '../program/idl/halisi.json'
import { ApiError, FeeError, NeedProfileError, isServiceError, solHelp } from './errors'
import type { FeeReason } from './errors'
import { fmtSol, shorten } from './format'
import { PROGRAM_ID } from './pdas'

/**
 * SOL for a user-signed transaction, before it is sent. A new wallet (a Privy embedded wallet) has 0 SOL, so it does
 * not even exist on chain and every transaction fails with AccountNotFound. useSendTx (every on-chain action) asks
 * `ensureFunds` first: the transaction's need is worked out from its instructions (`txCost`), and a wallet short of it
 * gets test SOL from the local validator, or on devnet the API's free top-up (POST /api/account?op=sponsor: 0.02 SOL
 * once per account, for the profile's own wallet). When that is not possible the error says what to do. A tap-gated
 * action checks before the tap is spent too (TapDialog `fees`, the buy flow), with the known cost of what it sends
 * (`actionCost`).
 */

// ---- what a transaction costs the fee payer ----

/**
 * 8-byte discriminator + INIT_SPACE of each program account (anchor/programs/halisi/src/lib.rs, strings at their
 * max_len). test/fee-guard.test.ts encodes max-size accounts with the IDL to check them.
 */
export const ACCOUNT_SPACE = { Config: 145, Issuer: 82, Item: 258, TransferRecord: 142, Sale: 137, ReceiptUsed: 73 } as const
export type AccountName = keyof typeof ACCOUNT_SPACE

/** An SPL token account; an associated one of Token-2022 also holds the account type and the ImmutableOwner extension. */
export const TOKEN_ACCOUNT_SPACE = 165
export const TOKEN_2022_ATA_SPACE = 170

/** The bytes of overhead every account is charged rent for, on top of its data. */
export const ACCOUNT_OVERHEAD_BYTES = 128

/**
 * Lamports of rent exemption per byte (overhead included) where the cluster cannot be asked: 3480 per byte-year x 2
 * years, mainnet's rate and a local validator's. Devnet charges less (5080 per byte in Nov 2026), so this is an upper
 * bound; useFeeGuard reads the cluster's own rate (`rentPerByte`) and every cost below takes it.
 */
export const DEFAULT_RENT_PER_BYTE = 6960

/**
 * The per-byte rate from the cluster's getMinimumBalanceForRentExemption(0): rent is (overhead + data) x a fixed rate,
 * so the minimum of an empty account gives it (rounded up, to stay an upper bound). The fixed rate if it is unusable.
 */
export const rentPerByte = (minimumForEmpty: number): number =>
  Number.isFinite(minimumForEmpty) && minimumForEmpty >= 0 ? Math.ceil(minimumForEmpty / ACCOUNT_OVERHEAD_BYTES) : DEFAULT_RENT_PER_BYTE

/** Rent exemption of an account with `space` data bytes: (128 bytes of overhead + data) x the cluster's rate. */
export const rentExemptLamports = (space: number, perByte = DEFAULT_RENT_PER_BYTE): number => (ACCOUNT_OVERHEAD_BYTES + space) * perByte

/** A wallet must keep this much after any transaction (or be emptied), else the runtime refuses it (InsufficientFundsForRent). */
export const WALLET_RENT_LAMPORTS = rentExemptLamports(0)

export const LAMPORTS_PER_SIGNATURE = 5000

/** Headroom over the exact need (a few signatures' worth), so a fee change does not leave a just-funded wallet short. */
export const FEE_MARGIN_LAMPORTS = 50_000

/**
 * What each program instruction does to its signer's SOL: the accounts it creates with the signer as payer
 * (`init, payer = ...`) and the ones it closes back to the signer (`close = seller` of cancel_sale; buy_with_usdc and
 * complete_mpesa_sale close the Sale to the seller, not to the buyer who signs). Every IDL instruction is listed
 * (test/fee-guard.test.ts).
 */
export const RENT_EFFECTS: Readonly<Record<string, { creates: readonly AccountName[]; refunds?: readonly AccountName[] }>> = {
  init_config: { creates: ['Config'] },
  update_config: { creates: [] },
  register_issuer: { creates: ['Issuer'] },
  approve_issuer: { creates: [] },
  register_item: { creates: ['Item', 'TransferRecord'] },
  transfer_item: { creates: ['TransferRecord'] },
  // closes an open Sale back to the owner; not counted, there may be none
  report_stolen: { creates: [] },
  mark_recovered: { creates: [] },
  list_for_sale: { creates: ['Sale'] },
  cancel_sale: { creates: [], refunds: ['Sale'] },
  buy_with_usdc: { creates: ['TransferRecord'] },
  complete_mpesa_sale: { creates: ['ReceiptUsed', 'TransferRecord'] },
}

const BY_DISCRIMINATOR = new Map<string, string>(idl.instructions.map((i) => [i.discriminator.join(','), i.name]))

export interface TxCost {
  /** Lamports the fee payer must hold: fees, the rent of what it creates, and its own rent exemption afterwards. */
  lamports: number
  /** Accounts created only when they do not exist yet (an idempotent token-account creation), with their rent. */
  ifMissing: { address: PublicKey; lamports: number }[]
}

/** One instruction's effect on the payer's SOL: the data sizes of the accounts it creates, then of those it gets back. */
interface RentStep {
  creates: readonly number[]
  refunds?: readonly number[]
}

const programStep = (name: string): RentStep => ({
  creates: RENT_EFFECTS[name].creates.map((a) => ACCOUNT_SPACE[a]),
  refunds: (RENT_EFFECTS[name].refunds ?? []).map((a) => ACCOUNT_SPACE[a]),
})

/** The need of a transaction from its signatures and its steps in order (the rent spent so far: peak and final). */
function costOf(signatures: number, steps: readonly RentStep[], perByte: number, ifMissing: TxCost['ifMissing'] = []): TxCost {
  let spent = 0
  let peak = 0
  for (const step of steps) {
    for (const space of step.creates) spent += rentExemptLamports(space, perByte)
    peak = Math.max(peak, spent)
    for (const space of step.refunds ?? []) spent -= rentExemptLamports(space, perByte)
  }
  const walletRent = rentExemptLamports(0, perByte)
  return {
    // the fee is taken first and must leave the wallet rent-exempt; each new account's rent must be there when it is
    // created (peak); at the end the wallet must still be rent-exempt (final)
    lamports: signatures * LAMPORTS_PER_SIGNATURE + Math.max(walletRent, peak, spent + walletRent) + FEE_MARGIN_LAMPORTS,
    ifMissing,
  }
}

/**
 * The SOL a transaction needs from its fee payer, read from its instructions (the way useSendTx sends them):
 * signatures (the payer, extra signers, and each signature an Ed25519 attestation carries: the runtime charges those
 * too), the rent of the program accounts each instruction creates (RENT_EFFECTS), refunds in between, and associated
 * token accounts (always for a plain create, `ifMissing` for an idempotent one). `perByte`: the cluster's rent rate.
 */
export function txCost(ixs: readonly TransactionInstruction[], extraSigners = 0, perByte = DEFAULT_RENT_PER_BYTE): TxCost {
  let signatures = 1 + extraSigners
  const steps: RentStep[] = []
  const ifMissing: TxCost['ifMissing'] = []
  for (const ix of ixs) {
    if (ix.programId.equals(Ed25519Program.programId)) {
      signatures += ix.data[0] ?? 0
    } else if (ix.programId.equals(PROGRAM_ID)) {
      const name = BY_DISCRIMINATOR.get(Array.from(ix.data.subarray(0, 8)).join(','))
      if (name && RENT_EFFECTS[name]) steps.push(programStep(name))
    } else if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      // keys: payer, the associated account, owner, mint, system program, token program; data: [] or [0] create, [1] idempotent
      const space = ix.keys[5]?.pubkey.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_ATA_SPACE : TOKEN_ACCOUNT_SPACE
      if (ix.data[0] === 1) ifMissing.push({ address: ix.keys[1].pubkey, lamports: rentExemptLamports(space, perByte) })
      else if (ix.data.length === 0 || ix.data[0] === 0) steps.push({ creates: [space] })
    }
  }
  return costOf(signatures, steps, perByte, ifMissing)
}

/** Every account the transaction may create counted (ifMissing included): the most it can need. */
export const maxLamports = (c: TxCost): number => c.lamports + c.ifMissing.reduce((s, a) => s + a.lamports, 0)

/**
 * What the app sends after a tap, known before the tap is collected: its program instructions in order, the signatures
 * its attestations carry (the tap; an M-Pesa purchase also the payment) and the seller's USDC account a USDC purchase
 * may create (counted always). The same as `txCost` of the real instructions (test/fee-guard.test.ts).
 */
const ACTIONS = {
  register: { steps: ['register_item'], attestations: 1 },
  list: { steps: ['list_for_sale'], attestations: 1 },
  relist: { steps: ['cancel_sale', 'list_for_sale'], attestations: 1 },
  transfer: { steps: ['transfer_item'], attestations: 1 },
  usdc: { steps: ['buy_with_usdc'], attestations: 1, tokenAccount: true },
  mpesa: { steps: ['complete_mpesa_sale'], attestations: 2 },
} as const satisfies Record<string, { steps: readonly string[]; attestations: number; tokenAccount?: boolean }>
export type FeeAction = keyof typeof ACTIONS

/**
 * The need of a tap-gated action, for the check before its tap is spent (TapDialog `fees`, the buy flow, which shows
 * its profile form there when the top-up needs one) and the USDC panel's "SOL for network fees". useSendTx checks the
 * real transaction again when it is sent, which then finds the SOL with one balance read.
 */
export function actionCost(action: FeeAction, perByte = DEFAULT_RENT_PER_BYTE): TxCost {
  const a = ACTIONS[action]
  const steps: RentStep[] = [...('tokenAccount' in a ? [{ creates: [TOKEN_ACCOUNT_SPACE] }] : []), ...a.steps.map(programStep)]
  return costOf(1 + a.attestations, steps, perByte)
}

// ---- who can fund it ----

/** The free top-up: the same amount as SPONSOR_LAMPORTS in app/api/_lib/sponsor.ts (test/fee-guard.test.ts). */
export const SPONSOR_TOPUP_LAMPORTS = 20_000_000

/** What the free top-up depends on. */
export interface TopUpContext {
  /** /api/health mode.sponsor; undefined when health could not be read (the top-up is then tried: its answer tells). */
  sponsorOffered: boolean | undefined
  /** This build has TagiFi accounts (Privy), and so the account menu with "Get devnet SOL". */
  accountsEnabled: boolean
  authenticated: boolean
  /** The TagiFi profile's wallet: null when there is no profile yet, undefined when it could not be read. */
  profileWallet: string | null | undefined
}

/** Where the top-up context comes from: /api/health and the session (auth/session.ts), which can read the profile again. */
export interface TopUpSources {
  /** /api/health, null when it could not be read. */
  health: { mode: { sponsor: boolean } } | null
  session: { enabled: boolean; authenticated: boolean; account: { wallet: string } | null | undefined; accountError: string | null }
  /** Read the profile from the API again: null when there is none, undefined when it could not be read. */
  reload: () => Promise<{ wallet: string } | null | undefined>
}

/**
 * The top-up context of this moment. A profile still loading (right after the login) or one the session failed to
 * load (account null with an accountError) is read again: only the API's own "no profile" counts as none, never a
 * failed read (the profile form would then replace the existing profile). Still unread: undefined (try again).
 */
export async function topUpContextOf(src: TopUpSources): Promise<TopUpContext> {
  const s = src.session
  const stale = s.authenticated && (s.account === undefined || s.accountError !== null)
  const account = stale ? await src.reload().catch(() => undefined) : s.account
  return {
    sponsorOffered: src.health ? src.health.mode.sponsor : undefined,
    accountsEnabled: s.enabled,
    authenticated: s.authenticated,
    profileWallet: account === undefined ? undefined : (account?.wallet ?? null),
  }
}

export type FundingPlan = { kind: 'airdrop' } | { kind: 'sponsor' } | { kind: 'refuse'; reason: FeeReason }

/**
 * How a wallet short of SOL gets it: an airdrop on a local validator; on devnet the free top-up, which the API gives
 * only to a logged-in user's profile wallet (once); otherwise nothing, and why.
 */
export function fundingPlan(cluster: 'devnet' | 'localnet', wallet: string, c: TopUpContext): FundingPlan {
  if (cluster === 'localnet') return { kind: 'airdrop' }
  if (c.sponsorOffered === false || !c.accountsEnabled) return { kind: 'refuse', reason: 'NO_SPONSOR' }
  if (!c.authenticated) return { kind: 'refuse', reason: 'LOG_IN' }
  if (c.profileWallet === null) return { kind: 'refuse', reason: 'NO_PROFILE' }
  if (c.profileWallet === undefined) return { kind: 'refuse', reason: 'PROFILE_UNREADABLE' }
  if (c.profileWallet !== wallet) return { kind: 'refuse', reason: 'OTHER_WALLET' }
  return { kind: 'sponsor' }
}

/**
 * The error for `reason`, in words that say what to do (shown as is by friendlyError). `cluster` and `walletMenu` (a
 * Privy build, whose account menu links to the faucet) pick where it says to get SOL by hand.
 */
export function fundingError(
  reason: FeeReason,
  x: { wallet: string; balance: number; need: number; profileWallet?: string | null; cluster?: 'devnet' | 'localnet'; walletMenu?: boolean },
): FeeError {
  const addr = shorten(x.wallet)
  const short = `Your wallet (${addr}) needs about ${fmtSol(x.need, 'en-US')} SOL for this transaction (network fee and rent) and has ${fmtSol(x.balance, 'en-US')} SOL.`
  const help = solHelp({ cluster: x.cluster ?? 'devnet', walletMenu: x.walletMenu ?? true })
  // after "or": "or get devnet SOL at ..."
  const orHelp = `or ${help.charAt(0).toLowerCase()}${help.slice(1)}`
  switch (reason) {
    case 'NO_PROFILE':
      return new NeedProfileError(`${short} Save your name and phone once on the Account page (#/account) and TagiFi sends it free devnet SOL. Then try again.`)
    case 'NO_SPONSOR':
      return new FeeError(reason, `${short} ${help}`)
    case 'LOG_IN':
      return new FeeError(reason, `${short} Log in to TagiFi (top right) and save your profile to get it free, ${orHelp}`)
    case 'PROFILE_UNREADABLE':
      return new FeeError(reason, `${short} TagiFi could not read your profile just now to send you free SOL. Try again in a moment, ${orHelp}`)
    case 'OTHER_WALLET':
      return new FeeError(
        reason,
        `${short} TagiFi sends free SOL only to the wallet in your profile (${shorten(x.profileWallet ?? '')}): switch to it in the wallet menu, ${orHelp}`,
      )
    case 'SPONSOR_USED':
      return new FeeError(reason, `${short} It already received its one free SOL top-up. ${help}`)
    case 'SPONSOR_BUSY':
      return new FeeError(reason, `${short} TagiFi cannot send free SOL just now (too many top-ups at the moment, or the service is busy). Try again later, ${orHelp}`)
    case 'NOT_ARRIVED':
      return new FeeError(reason, 'The SOL for network fees has not arrived in your wallet yet. Try again in a moment.')
  }
}

// ---- getting it ----

export interface FundingDeps {
  wallet: string
  cluster: 'devnet' | 'localnet'
  /** The wallet's balance (confirmed). */
  balance(): Promise<number>
  /** Whether each of these accounts exists already. */
  exists(addresses: PublicKey[]): Promise<boolean[]>
  airdrop(lamports: number): Promise<void>
  /** POST /api/account?op=sponsor (throws ApiError). */
  sponsor(): Promise<unknown>
  /** Read only when the wallet is short on devnet. */
  topUpContext(): Promise<TopUpContext>
  /**
   * Wallets whose one free top-up is gone (sent to them, or the API said SPONSOR_USED), kept for the page's life: a
   * later shortfall says so at once instead of asking the API again (each ask counts against its limits).
   */
  usedTopUps: Set<string>
  /** Progress text while funding (null when done). */
  note(text: string | null): void
  sleep(ms: number): Promise<void>
}

/** Test SOL from a local validator. */
export const AIRDROP_LAMPORTS = 1_000_000_000
/** How long to wait for a top-up to show in the balance. */
export const FUNDING_WAIT = { tries: 30, everyMs: 1000 } as const
/**
 * How long to wait after SPONSOR_USED: the API refuses a second top-up as soon as the first is sent, before it shows
 * in the balance (another tab of the same user), so it may still be on its way.
 */
export const USED_WAIT = { tries: 10, everyMs: 1000 } as const

/**
 * The API could not send the top-up just now (its per-network or hourly limits, the transfer failed, or the API, its
 * store or its RPC could not be reached): the user is told to try later or use the faucet, not shown the raw error.
 */
const sponsorBusy = (e: ApiError) => e.code === 'SPONSOR_FAILED' || isServiceError(e)

/**
 * Make sure the wallet holds `cost` before the transaction is simulated and signed: nothing when it does (one balance
 * read, so checking again before a later transaction never funds twice), else one airdrop or one free top-up, then
 * wait until it shows. Throws a FeeError (NeedProfileError for a missing profile) that says what to do otherwise.
 */
export async function ensureFunds(d: FundingDeps, cost: TxCost): Promise<'enough' | 'funded'> {
  const balance = await d.balance()
  let need = maxLamports(cost)
  if (balance >= need) return 'enough'
  if (cost.ifMissing.length) {
    const found = await d.exists(cost.ifMissing.map((a) => a.address))
    need = cost.lamports + cost.ifMissing.reduce((s, a, i) => s + (found[i] ? 0 : a.lamports), 0)
    if (balance >= need) return 'enough'
  }
  const ctx = d.cluster === 'localnet' ? null : await d.topUpContext()
  const plan = ctx ? fundingPlan(d.cluster, d.wallet, ctx) : ({ kind: 'airdrop' } as const)
  const fail = (reason: FeeReason, cause?: unknown) => {
    const e = fundingError(reason, { wallet: d.wallet, balance, need, profileWallet: ctx?.profileWallet, cluster: d.cluster, walletMenu: ctx?.accountsEnabled })
    if (cause !== undefined) e.cause = cause
    return e
  }
  if (plan.kind === 'refuse') throw fail(plan.reason)
  if (plan.kind === 'sponsor' && d.usedTopUps.has(d.wallet)) throw fail('SPONSOR_USED')
  const low = balance === 0 ? 'Your new wallet has no SOL for network fees yet.' : 'Your wallet is low on SOL for network fees.'
  const arrives = async (wait: { tries: number; everyMs: number }) => {
    for (let i = 0; i < wait.tries; i++) {
      if ((await d.balance()) >= need) return true
      await d.sleep(wait.everyMs)
    }
    return false
  }
  try {
    let sent = false
    if (plan.kind === 'airdrop') {
      d.note(`${low} Getting test SOL from the local validator…`)
      await d.airdrop(Math.max(AIRDROP_LAMPORTS, need))
    } else {
      d.note(`${low} TagiFi is sending it ${fmtSol(SPONSOR_TOPUP_LAMPORTS, 'en-US')} devnet SOL (once)…`)
      try {
        await d.sponsor()
        sent = true
      } catch (e) {
        if (!(e instanceof ApiError)) throw e
        if (e.code === 'SPONSOR_USED') {
          d.usedTopUps.add(d.wallet)
          d.note(`${low} Checking whether its free SOL top-up has arrived…`)
          if (await arrives(USED_WAIT)) return 'funded'
          throw fail('SPONSOR_USED', e)
        }
        if (e.code === 'NO_ACCOUNT') throw fail('NO_PROFILE', e)
        if (e.code === 'SPONSOR_DISABLED' || e.code === 'SPONSOR_MAINNET') throw fail('NO_SPONSOR', e)
        if (sponsorBusy(e)) throw fail('SPONSOR_BUSY', e)
        // SPONSOR_NOT_NEEDED: SOL arrived meanwhile (another tab's top-up); wait for it like for ours
        if (e.code !== 'SPONSOR_NOT_NEEDED') throw e
      }
    }
    if (await arrives(FUNDING_WAIT)) {
      if (sent) d.usedTopUps.add(d.wallet)
      return 'funded'
    }
    // not marked as used: the next try asks again, gets SPONSOR_USED and waits for this top-up once more
    throw fail('NOT_ARRIVED')
  } finally {
    d.note(null)
  }
}

/**
 * Runs `fn` for a key only after the previous run for that key has settled: two transactions started at once by the
 * same wallet (a double click, two components) check and top it up one after the other, so the second sees the SOL
 * the first brought instead of asking for the one free top-up again.
 */
export function oneAtATime() {
  const tails = new Map<string, Promise<void>>()
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(fn)
    const tail = run.then(
      () => {},
      () => {},
    )
    tails.set(key, tail)
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key)
    })
    return run
  }
}
