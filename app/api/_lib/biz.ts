/**
 * Business (issuer) onboarding: a signed-in user applies with the company's registration number; the KYB provider
 * checks it against the registry; an admin reviews it. Approval here is off-chain only: the on-chain approve_issuer is
 * still sent by the admin wallet from the admin UI (register_issuer is permissionless, so the admin approves only
 * KYB-checked issuers). Nothing of this goes on chain.
 *
 * Data minimisation: the company name, its registration number and type, the optional company KRA PIN, one contact
 * (name, phone, optional email), the issuer wallet and the KYB summary (no raw provider response, no director data).
 * One application per user (rejected: kept 90 days; others: 2 years) in the business repository (db/: Postgres when
 * POSTGRES_URL is set, else the store's biz:<userId>, biz-id:<id>, biz-wallet:<wallet> (approved) and biz:all).
 */
import { randomBytes } from 'node:crypto'
import type { BizApplication, BizPublicResponse } from '../../shared/api-contract.js'
import { e164Kenya, getAccount, parseName } from './account.js'
import { pubkeyBytes } from './attestation.js'
import { requireAdmin, verifyWalletOwnership, type AuthUser } from './auth.js'
import { notify } from './integrations/messaging/notify.js'
import { kybProvider } from './integrations/registry.js'
import { namesMatch, parseKraPin, parseRegistration } from './integrations/kyb/registration.js'
import { repos } from './db/index.js'
import { BIZ_ALL_MAX } from './db/kv.js'
import { getStore } from './store.js'
import { ApiError } from './util.js'

const TTL = 2 * 365 * 24 * 3600
const REJECTED_TTL = 90 * 24 * 3600
/** The admin queue's length. */
const ALL_MAX = BIZ_ALL_MAX
/** Tries of an admin decision when the application changes at the same moment (Postgres compare-and-set). */
const REVIEW_TRIES = 3
/** Registry lookups are billed (Smile ID, Dojah) and each one messages the contact: per user and in all, per day. */
export const KYB_PER_USER_DAY = 3
export const KYB_PER_DAY = 200
const DAY_SECS = 24 * 3600

const email = (v: unknown): string | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const s = typeof v === 'string' ? v.trim() : ''
  if (s.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new ApiError(400, 'BAD_EMAIL', 'Enter a valid email address or leave it empty')
  return s.toLowerCase()
}

/** A base58 Solana public key (32 bytes); anything else is no wallet. */
const isPubkey = (s: string): boolean => {
  try {
    pubkeyBytes(s)
    return true
  } catch {
    return false
  }
}

const postal = (v: unknown, re: RegExp, max: number): string | undefined => (typeof v === 'string' && re.test(v.trim()) ? v.trim().slice(0, max) : undefined)

/** POST op=apply: create or replace the caller's application (not while approved), run the KYB check. */
export async function applyBusiness(user: AuthUser, b: Record<string, unknown>, nowMs = Date.now()): Promise<BizApplication> {
  if (b.consent !== true) throw new ApiError(400, 'CONSENT_REQUIRED', 'Agree to the processing of the business details for verification')
  const companyName = parseName(b.companyName, 'company name', 120)
  const reg = parseRegistration(b.registrationNumber)
  const kraPin = parseKraPin(b.kraPin)
  const c = (b.contact && typeof b.contact === 'object' ? b.contact : {}) as Record<string, unknown>
  const account = await getAccount(user.userId)
  const contact = { name: parseName(c.name, 'contact name', 80), email: email(c.email), phone: e164Kenya(c.phone ?? account?.phone) }
  const issuerWallet = typeof b.issuerWallet === 'string' ? b.issuerWallet : ''
  if (!(account && account.wallet === issuerWallet)) verifyWalletOwnership(user, issuerWallet, b.walletProof, nowMs)
  const store = getStore()
  const prev = await repos().biz.get(user.userId)
  if (prev?.status === 'approved' && prev.issuerWallet === issuerWallet && prev.registrationNumber === reg.number)
    throw new ApiError(409, 'BIZ_APPROVED', 'This business is already approved')
  const id = prev?.id ?? `biz_${randomBytes(9).toString('base64url')}`
  // the same company verified within a day: its result again, no new (billed) lookup
  const reuse =
    prev?.kyb?.status === 'verified' && prev.registrationNumber === reg.number && prev.companyName === companyName && nowMs - prev.kyb.checkedAt < DAY_SECS * 1000 ? prev.kyb : null
  if (!reuse && ((await store.incr(`kyb-user:${user.userId}`, DAY_SECS)) > KYB_PER_USER_DAY || (await store.incr(`kyb-day:${new Date(nowMs).toISOString().slice(0, 10)}`, DAY_SECS)) > KYB_PER_DAY))
    throw new ApiError(429, 'RATE_LIMITED', 'Too many registry checks today. Try again tomorrow.')
  const kyb =
    reuse ??
    (await kybProvider()
      .verify({ jobId: `${id}-${nowMs.toString(36)}`, userId: user.userId, registrationNumber: reg.number, companyName, postalCode: postal(b.postalCode, /^\d{5}$/, 5), postalAddress: postal(b.postalAddress, /^[\w\s,./-]{1,60}$/, 60) })
      .catch((err) => {
        if (err instanceof ApiError) throw err
        throw new ApiError(502, 'KYB_ERROR', 'The registry check failed. Try again later.')
      }))
  if (kyb.legalName && kyb.nameMatch === undefined) kyb.nameMatch = namesMatch(kyb.legalName, companyName)
  const app: BizApplication = {
    id,
    companyName,
    registrationNumber: reg.number,
    registrationType: reg.type,
    kraPin,
    contact,
    issuerWallet,
    status: 'pending_review',
    kyb,
    consentAt: nowMs,
    createdAt: prev?.createdAt ?? nowMs,
    updatedAt: nowMs,
  }
  await repos().biz.put(user.userId, app, prev, TTL)
  const status = kyb.status === 'verified' ? `registry: found${kyb.simulated ? ' (simulated)' : ''}` : `registry: ${kyb.status.replace('_', ' ')}`
  await notify('kyb_result', [{ to: 'business', phone: contact.phone, userId: user.userId }], { status })
  return app
}

export async function bizStatus(user: AuthUser): Promise<BizApplication | null> {
  return repos().biz.get(user.userId)
}

/** POST op=list (admin): every application, newest first. */
export async function listApplications(proof: unknown): Promise<BizApplication[]> {
  await requireAdmin('biz-list', proof)
  return repos().biz.list(ALL_MAX)
}

/** The admin signature's target for a review: the application, the decision and the version reviewed (its updatedAt). */
export const reviewTarget = (id: string, decision: 'approve' | 'reject', updatedAt: number): string => `${id}:${decision}:${updatedAt}`

/**
 * POST op=review (admin): approve or reject one application, with a note. The admin signs the version they read
 * (updatedAt): if the applicant changed it since, 409 BIZ_CHANGED, so a decision never lands on content nobody reviewed.
 */
export async function reviewApplication(b: Record<string, unknown>, nowMs = Date.now()): Promise<BizApplication> {
  const decision = b.decision === 'approve' || b.decision === 'reject' ? b.decision : null
  if (!decision) throw new ApiError(400, 'BAD_REQUEST', 'decision must be approve or reject')
  const id = typeof b.id === 'string' ? b.id : ''
  const seen = typeof b.updatedAt === 'number' && Number.isSafeInteger(b.updatedAt) && b.updatedAt > 0 ? b.updatedAt : null
  if (seen === null) throw new ApiError(400, 'BAD_REQUEST', 'updatedAt (the version of the application reviewed) is required')
  const admin = await requireAdmin('biz-review', b.admin, reviewTarget(id, decision, seen), nowMs)
  const note = typeof b.note === 'string' ? b.note.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined : undefined
  for (let attempt = 0; attempt < REVIEW_TRIES; attempt++) {
    const found = /^biz_[A-Za-z0-9_-]{6,30}$/.test(id) ? await repos().biz.byId(id) : null
    if (!found || found.app.value.id !== id) throw new ApiError(404, 'NO_APPLICATION', 'No such application')
    if (found.app.value.updatedAt !== seen) throw new ApiError(409, 'BIZ_CHANGED', 'The application changed after you opened it. Reload it and review it again.')
    const { userId } = found
    const app: BizApplication = { ...found.app.value, status: decision === 'approve' ? 'approved' : 'rejected', review: { decision, note, by: admin, at: nowMs }, updatedAt: nowMs }
    // compare-and-set: another write in between (the applicant, or another approval of the same wallet) means a re-read,
    // and the version check above refuses content the admin did not see
    if (!(await repos().biz.decide(userId, found.app, app, decision === 'approve' ? TTL : REJECTED_TTL))) continue
    await notify('biz_review', [{ to: 'business', phone: app.contact.phone, userId }], { status: decision === 'approve' ? 'approved' : 'rejected', note })
    return app
  }
  throw new ApiError(409, 'BAD_REQUEST', 'The application changed during the review. Try again.')
}

/** GET op=public&wallet=: the approved business behind an issuer wallet (name only), for a "KYB verified" badge. */
export async function publicBusiness(wallet: string | undefined): Promise<BizPublicResponse['business']> {
  if (!wallet || !isPubkey(wallet)) return null
  const a = await repos().biz.byApprovedWallet(wallet)
  if (!a || a.status !== 'approved' || a.issuerWallet !== wallet) return null
  return { companyName: a.companyName, issuerWallet: a.issuerWallet, approvedAt: a.review?.at ?? a.updatedAt }
}
