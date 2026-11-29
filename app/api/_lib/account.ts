/**
 * Accounts, keyed by the Privy user id: a display name, a Kenyan phone (for notifications, WhatsApp chat when the user
 * opts in, and M-Pesa when it is on), roles and one Solana wallet the user proved (identity token or wallet
 * signature). No email, no ID numbers; deleted on request.
 * Kept for 1 year, renewed on every update, in the profiles repository (db/: Postgres when POSTGRES_URL is set, else
 * the store's acct:<userId> -> Account and acct-wallet:<wallet> -> userId).
 */
import type { Account, AccountRole } from '../../shared/api-contract.js'
import { verifyWalletOwnership, type AuthUser } from './auth.js'
import { repos } from './db/index.js'
import { normalizePhone } from './mpesa/phone.js'
import { ApiError, cleanText } from './util.js'

export { accountKey, walletKey } from './db/kv.js'

export const ACCOUNT_TTL = 365 * 24 * 3600
const ROLES: readonly AccountRole[] = ['buyer', 'seller', 'business']

/** +2547XXXXXXXX / +2541XXXXXXXX from 07.., 01.., 2547.., +2547.. input (400 BAD_PHONE otherwise). */
export const e164Kenya = (p: unknown): string => `+${normalizePhone(p)}`
/** The Daraja form (2547XXXXXXXX) of an E.164 number. */
export const darajaPhone = (e164: string): string => e164.replace(/^\+/, '')

export function parseName(v: unknown, what = 'display name', max = 40): string {
  const s = typeof v === 'string' ? cleanText(v) : ''
  if (s.length < 1 || s.length > max) throw new ApiError(400, 'BAD_NAME', `Enter a ${what} of 1 to ${max} characters`)
  return s
}

export function parseRoles(v: unknown): AccountRole[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > ROLES.length || !v.every((r) => ROLES.includes(r as AccountRole)))
    throw new ApiError(400, 'BAD_ROLES', 'roles must list buyer, seller and/or business')
  return [...new Set(v as AccountRole[])]
}

/** whatsappOptIn: true or false (400 BAD_REQUEST otherwise); undefined when the field is absent. */
export function parseOptIn(v: unknown): boolean | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'boolean') throw new ApiError(400, 'BAD_REQUEST', 'whatsappOptIn must be true or false')
  return v
}

const withOptIn = (a: Account | null): Account | null => (a ? { ...a, whatsappOptIn: a.whatsappOptIn === true } : null)

/** The stored profile (profiles saved before whatsappOptIn existed read as opted out). */
export async function getAccount(userId: string): Promise<Account | null> {
  return withOptIn(await repos().profiles.get(userId))
}

/** The account that holds `wallet`, if any. */
export async function accountByWallet(wallet: string): Promise<Account | null> {
  return withOptIn(await repos().profiles.byWallet(wallet))
}

/** The caller's account, or 403 NO_ACCOUNT (register first). */
export async function requireAccount(user: AuthUser): Promise<Account> {
  const a = await getAccount(user.userId)
  if (!a) throw new ApiError(403, 'NO_ACCOUNT', 'Create your TagiFi profile first')
  return a
}

const walletTaken = () =>
  new ApiError(409, 'WALLET_TAKEN', 'This wallet is linked to another TagiFi account. Log in with that account, or link another wallet there first.')

async function save(a: Account, previousWallet?: string): Promise<Account> {
  // One wallet, one account: orders, notifications and payouts find the seller by wallet, so a link (even with a valid
  // wallet signature, e.g. phished) never takes the wallet over from the account that holds it.
  const holder = await accountByWallet(a.wallet)
  if (holder && holder.userId !== a.userId) throw walletTaken()
  // Postgres also refuses it by its unique wallet index (two links of one wallet at the same time)
  if ((await repos().profiles.save(a, previousWallet, ACCOUNT_TTL)) === 'wallet_taken') throw walletTaken()
  return a
}

/** POST op=register: create or replace the caller's profile (all fields, consent required). */
export async function registerAccount(user: AuthUser, b: Record<string, unknown>, nowMs = Date.now()): Promise<Account> {
  if (b.consent !== true) throw new ApiError(400, 'CONSENT_REQUIRED', 'Agree to keep your profile and receive order notifications')
  const displayName = parseName(b.displayName)
  const phone = e164Kenya(b.phone)
  const optIn = parseOptIn(b.whatsappOptIn)
  const roles = parseRoles(b.roles)
  const wallet = typeof b.wallet === 'string' ? b.wallet : ''
  const walletVerifiedBy = verifyWalletOwnership(user, wallet, b.walletProof, nowMs)
  const prev = await getAccount(user.userId)
  const a: Account = {
    userId: user.userId,
    displayName,
    phone,
    whatsappOptIn: optIn ?? prev?.whatsappOptIn ?? false,
    roles,
    wallet,
    walletVerifiedBy,
    consentAt: prev?.consentAt ?? nowMs,
    createdAt: prev?.createdAt ?? nowMs,
    updatedAt: nowMs,
  }
  return save(a, prev?.wallet)
}

/** POST op=update: change some fields of an existing profile (a new wallet needs a proof). */
export async function updateAccount(user: AuthUser, b: Record<string, unknown>, nowMs = Date.now()): Promise<Account> {
  const prev = await requireAccount(user)
  const next: Account = { ...prev, updatedAt: nowMs }
  if (b.displayName !== undefined) next.displayName = parseName(b.displayName)
  if (b.phone !== undefined) next.phone = e164Kenya(b.phone)
  const optIn = parseOptIn(b.whatsappOptIn)
  if (optIn !== undefined) next.whatsappOptIn = optIn
  if (b.roles !== undefined) next.roles = parseRoles(b.roles)
  if (b.wallet !== undefined && b.wallet !== prev.wallet) {
    const wallet = typeof b.wallet === 'string' ? b.wallet : ''
    next.walletVerifiedBy = verifyWalletOwnership(user, wallet, b.walletProof, nowMs)
    next.wallet = wallet
  }
  return save(next, prev.wallet)
}

/** POST op=delete: remove the profile and its wallet index (orders keep only what they need for 14 days). */
export async function deleteAccount(user: AuthUser): Promise<void> {
  await repos().profiles.delete(user.userId)
}
