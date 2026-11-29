/**
 * Who is calling. Three kinds of proof:
 * - Accounts (buyers, sellers, businesses): a Privy access token, `Authorization: Bearer <token>`. An ES256 JWT,
 *   verified against the app's JWKS (https://auth.privy.io/api/v1/apps/<appId>/jwks.json, cached) or against
 *   PRIVY_VERIFICATION_KEY (SPKI PEM) when set: iss "privy.io", aud = the app id (PRIVY_APP_ID or VITE_PRIVY_APP_ID),
 *   not expired. sub (the Privy user id, did:privy:...) is the account key. Optionally `privy-id-token: <identity
 *   token>` (same checks, same sub) lists the user's linked wallets. An identity token is refused as the Bearer token.
 * - A wallet: an Ed25519 signMessage over walletProofMessage (ts within 5 minutes), binding it to the Privy user.
 * - Admins: a fresh signature by an admin wallet (Config.admin on chain, or HALISI_ADMIN_WALLETS) over
 *   adminProofMessage; each signed message is accepted once.
 */
import { createPublicKey, verify as cryptoVerify, type KeyObject, type webcrypto } from 'node:crypto'
import { PublicKey } from '@solana/web3.js'
import nacl from 'tweetnacl'
import type { AdminProof, WalletProof } from '../../shared/api-contract.js'
import { pubkeyBytes } from './attestation.js'
import { configPda, decodeConfig, getAccountData } from './chain.js'
import { e } from './config.js'
import { header, type Req } from './http.js'
import { privyAppId } from './integrations/config.js'
import { getStore } from './store.js'
import { ApiError, sha256 } from './util.js'

export const PRIVY_ISSUER = 'privy.io'
const JWKS_TTL_MS = 60 * 60_000
const JWKS_REFETCH_MIN_MS = 60_000
/** Clock skew allowed on exp / iat. */
const LEEWAY_SECS = 30
export const PROOF_MAX_AGE_MS = 5 * 60_000
const PROOF_MAX_FUTURE_MS = 60_000

export interface PrivyClaims {
  sub: string
  iss: string
  aud: string | string[]
  exp: number
  iat?: number
  sid?: string
  linked_accounts?: unknown
}

export interface AuthUser {
  userId: string
  /** Solana wallets linked to the user, from the identity token (empty without one). */
  linkedWallets: string[]
}

// ---- JWKS ----

type JsonWebKey = webcrypto.JsonWebKey
export type JwksSource = (appId: string) => Promise<{ keys: JsonWebKey[] }>

const fetchJwks: JwksSource = async (appId) => {
  const r = await fetch(`https://auth.privy.io/api/v1/apps/${encodeURIComponent(appId)}/jwks.json`, { signal: AbortSignal.timeout(8000) }).catch(() => null)
  if (!r || !r.ok) throw new ApiError(503, 'AUTH_DISABLED', 'Could not load the login service keys. Try again.')
  return (await r.json()) as { keys: JsonWebKey[] }
}

let jwksSource: JwksSource = fetchJwks
let jwks: { appId: string; byKid: Map<string, KeyObject>; all: KeyObject[]; at: number } | null = null
let lastFetch = 0

/** Tests: serve the JWKS from `src` instead of Privy (null restores Privy). Clears the cache. */
export function setJwksSource(src: JwksSource | null): void {
  jwksSource = src ?? fetchJwks
  jwks = null
  lastFetch = 0
}

async function loadJwks(appId: string): Promise<void> {
  lastFetch = Date.now()
  const { keys } = await jwksSource(appId)
  const byKid = new Map<string, KeyObject>()
  const all: KeyObject[] = []
  for (const k of Array.isArray(keys) ? keys : []) {
    if (k.kty !== 'EC' || k.crv !== 'P-256') continue
    try {
      const key = createPublicKey({ key: k, format: 'jwk' })
      all.push(key)
      const kid = (k as { kid?: unknown }).kid
      if (typeof kid === 'string') byKid.set(kid, key)
    } catch {
      /* skip a malformed key */
    }
  }
  jwks = { appId, byKid, all, at: Date.now() }
}

async function verificationKeys(appId: string, kid: string | undefined): Promise<KeyObject[]> {
  const pem = e('PRIVY_VERIFICATION_KEY')
  if (pem) {
    try {
      return [createPublicKey(pem.replace(/\\n/g, '\n'))]
    } catch {
      throw new ApiError(503, 'MISCONFIGURED', 'Server is not configured: PRIVY_VERIFICATION_KEY is not a valid public key')
    }
  }
  const now = Date.now()
  const stale = !jwks || jwks.appId !== appId || now - jwks.at > JWKS_TTL_MS
  const unknownKid = !!kid && !!jwks && !jwks.byKid.has(kid) && now - lastFetch > JWKS_REFETCH_MIN_MS
  if (stale || unknownKid) await loadJwks(appId)
  if (kid && jwks!.byKid.size) return jwks!.byKid.has(kid) ? [jwks!.byKid.get(kid)!] : []
  return jwks!.all
}

// ---- JWT ----

const badToken = (why = 'Your login has expired. Log in again.') => new ApiError(401, 'BAD_TOKEN', why)

function decodePart(p: string): Record<string, unknown> {
  try {
    const v = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch {
    /* fall through */
  }
  throw badToken('Invalid login token')
}

/** Verify a Privy ES256 JWT (access or identity token) for `appId`; its claims, or 401 BAD_TOKEN. */
export async function verifyPrivyJwt(token: string, appId: string, nowMs = Date.now()): Promise<PrivyClaims> {
  if (typeof token !== 'string' || token.length > 8192) throw badToken('Invalid login token')
  const parts = token.split('.')
  if (parts.length !== 3) throw badToken('Invalid login token')
  const [h, p, s] = parts
  const head = decodePart(h)
  if (head.alg !== 'ES256') throw badToken('Invalid login token')
  const sig = Buffer.from(s, 'base64url')
  if (sig.length !== 64) throw badToken('Invalid login token')
  const keys = await verificationKeys(appId, typeof head.kid === 'string' ? head.kid : undefined)
  const signed = Buffer.from(`${h}.${p}`)
  if (!keys.some((key) => cryptoVerify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, sig))) throw badToken('Invalid login token')
  const c = decodePart(p) as Partial<PrivyClaims>
  const now = Math.floor(nowMs / 1000)
  if (c.iss !== PRIVY_ISSUER) throw badToken('Invalid login token')
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud]
  if (!aud.includes(appId)) throw badToken('Invalid login token')
  if (typeof c.exp !== 'number' || c.exp + LEEWAY_SECS < now) throw badToken()
  if (typeof c.iat === 'number' && c.iat - LEEWAY_SECS > now) throw badToken('Invalid login token')
  if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 128) throw badToken('Invalid login token')
  return c as PrivyClaims
}

/** Solana wallet addresses in an identity token's linked_accounts claim (a JSON string or an array). */
export function linkedSolanaWallets(claim: unknown): string[] {
  let list: unknown = claim
  if (typeof claim === 'string') {
    try {
      list = JSON.parse(claim)
    } catch {
      return []
    }
  }
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const a of list as Array<Record<string, unknown>>) {
    const chain = a?.chain_type ?? a?.chainType
    if (a?.type === 'wallet' && chain === 'solana' && typeof a.address === 'string' && a.address.length <= 44) out.push(a.address)
  }
  return out
}

/** The caller's Privy user (401 without a valid token, 503 when accounts are not configured). */
export async function requireUser(req: Req): Promise<AuthUser> {
  const appId = privyAppId()
  if (!appId) throw new ApiError(503, 'AUTH_DISABLED', 'Accounts are not configured on this server (PRIVY_APP_ID)')
  const authz = header(req, 'authorization') ?? ''
  const m = /^Bearer\s+(\S+)$/i.exec(authz.trim())
  if (!m) throw new ApiError(401, 'AUTH_REQUIRED', 'Log in first')
  const claims = await verifyPrivyJwt(m[1], appId)
  // An identity token (it carries linked_accounts) lives longer and travels more freely: never a session by itself.
  if (claims.linked_accounts !== undefined) throw badToken('Send the access token as the Bearer token, not the identity token')
  let linkedWallets: string[] = []
  const idToken = header(req, 'privy-id-token')
  if (idToken) {
    const id = await verifyPrivyJwt(idToken, appId)
    if (id.sub !== claims.sub) throw badToken('The identity token belongs to another user')
    linkedWallets = linkedSolanaWallets(id.linked_accounts)
  }
  return { userId: claims.sub, linkedWallets }
}

// ---- wallet and admin proofs ----

/** The text a wallet signs to link itself to a Privy user (same text as app/src/lib/api.ts walletProofMessage). */
export const walletProofMessage = (userId: string, wallet: string, ts: number): string => `TagiFi wallet link\nuser:${userId}\nwallet:${wallet}\nts:${ts}`

/** The text an admin wallet signs for one admin request (same text as app/src/lib/api.ts adminProofMessage). */
export const adminProofMessage = (op: string, wallet: string, ts: number, target?: string): string =>
  `TagiFi admin\nop:${op}\nwallet:${wallet}\nts:${ts}${target ? `\ntarget:${target}` : ''}`

function checkTs(ts: unknown, nowMs: number, code: 'BAD_WALLET_PROOF' | 'BAD_ADMIN_PROOF'): number {
  if (typeof ts !== 'number' || !Number.isSafeInteger(ts)) throw new ApiError(400, code, 'The signed timestamp is missing')
  if (ts < nowMs - PROOF_MAX_AGE_MS || ts > nowMs + PROOF_MAX_FUTURE_MS) throw new ApiError(401, code, 'The signature is too old. Sign again.')
  return ts
}

function sigOk(message: string, signatureB64: unknown, wallet: string): boolean {
  if (typeof signatureB64 !== 'string' || signatureB64.length > 200) return false
  const sig = Buffer.from(signatureB64, 'base64')
  return sig.length === 64 && nacl.sign.detached.verify(Buffer.from(message, 'utf8'), sig, pubkeyBytes(wallet, 'wallet'))
}

/**
 * Whether `wallet` may be attached to `user`: linked to them in the identity token, or proven by `proof`.
 * Returns how it was verified; 403 BAD_WALLET_PROOF otherwise.
 */
export function verifyWalletOwnership(user: AuthUser, wallet: string, proof: unknown, nowMs = Date.now()): 'privy' | 'signature' {
  pubkeyBytes(wallet, 'wallet')
  if (user.linkedWallets.includes(wallet)) return 'privy'
  const p = proof as Partial<WalletProof> | undefined
  if (!p || typeof p !== 'object') throw new ApiError(403, 'BAD_WALLET_PROOF', 'Sign the wallet link message with this wallet first')
  const ts = checkTs(p.ts, nowMs, 'BAD_WALLET_PROOF')
  if (!sigOk(walletProofMessage(user.userId, wallet, ts), p.signature, wallet)) throw new ApiError(403, 'BAD_WALLET_PROOF', 'The wallet signature does not match')
  return 'signature'
}

/** HALISI_ADMIN_WALLETS (comma-separated base58), else the program's Config.admin read from chain. */
export async function isAdminWallet(wallet: string): Promise<boolean> {
  const list = (e('HALISI_ADMIN_WALLETS') ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
  if (list.includes(wallet)) return true
  const data = await getAccountData(configPda())
  if (!data) return false
  try {
    return decodeConfig(data).admin === new PublicKey(wallet).toBase58()
  } catch {
    return false
  }
}

/** An admin request: a fresh, unused signature by an admin wallet over adminProofMessage(op, wallet, ts, target). */
export async function requireAdmin(op: string, proof: unknown, target?: string, nowMs = Date.now()): Promise<string> {
  const p = proof as Partial<AdminProof> | undefined
  if (!p || typeof p !== 'object' || typeof p.wallet !== 'string') throw new ApiError(401, 'BAD_ADMIN_PROOF', 'Sign the admin request with the admin wallet')
  const ts = checkTs(p.ts, nowMs, 'BAD_ADMIN_PROOF')
  if (!sigOk(adminProofMessage(op, p.wallet, ts, target), p.signature, p.wallet)) throw new ApiError(401, 'BAD_ADMIN_PROOF', 'The admin signature does not match')
  if (!(await isAdminWallet(p.wallet))) throw new ApiError(403, 'NOT_ADMIN', 'This wallet is not an admin')
  // single use per signed message, not per signature text: base64 has several spellings of the same bytes, and
  // Ed25519 in tweetnacl accepts a second (non-canonical) signature for the same message
  const msg = adminProofMessage(op, p.wallet, ts, target)
  const fresh = await getStore().setNX(`admin-msg:${sha256(Buffer.from(msg, 'utf8')).toString('hex').slice(0, 40)}`, 1, Math.ceil((PROOF_MAX_AGE_MS + PROOF_MAX_FUTURE_MS) / 1000) + 60)
  if (!fresh) throw new ApiError(401, 'BAD_ADMIN_PROOF', 'This admin signature was already used. Sign again.')
  return p.wallet
}
