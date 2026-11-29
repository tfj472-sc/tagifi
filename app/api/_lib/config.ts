import { ApiError, hexToBytes } from './util.js'
import type { SunKeys } from './sun.js'

const env = (k: string): string | undefined => {
  const v = process.env[k]
  return v === undefined || v === '' ? undefined : v
}

/**
 * A real deployment (any Vercel environment, or NODE_ENV=production). Deployments fail closed: no dev keys,
 * no dev secrets, no in-memory store, and the simulator stays off unless it is switched on explicitly.
 */
export const isDeployed = (): boolean => !!env('VERCEL') || env('NODE_ENV') === 'production'

/** Virtual chips, static-sticker URLs and mock M-Pesa. Locally on unless HALISI_ENABLE_SIM=0; deployed only with =1. */
export const simEnabled = (): boolean => {
  const v = env('HALISI_ENABLE_SIM')
  if (v === '1') return true
  if (v === '0') return false
  return !isDeployed()
}
/** No RPC calls at all: synthetic slot, chain lookups return null. Local testing only. */
export const offlineMode = (): boolean => env('HALISI_OFFLINE') === '1' && !isDeployed()
export const appUrl = (): string => (env('HALISI_APP_URL') ?? 'http://localhost:5199').replace(/\/+$/, '')

const misconfigured = (what: string) => new ApiError(503, 'MISCONFIGURED', `Server is not configured: ${what}`)

/** A URL setting as it may have been pasted: surrounding whitespace and one pair of matching quotes dropped. */
const urlSetting = (k: string): string | undefined => {
  const t = env(k)?.trim()
  const v = (t && /^(["'])[\s\S]*\1$/.test(t) ? t.slice(1, -1) : t)?.trim()
  return v || undefined
}

const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i

/**
 * The server's own Solana RPC endpoint, or what is wrong with its setting (names only, never the value). `warning`
 * says (without the value) that the setting was repaired or replaced, for /api/health.
 */
export type RpcSetting = { url: string; problem?: undefined; warning?: string } | { url?: undefined; problem: string; warning?: undefined }

/** The cluster the app runs on (VITE_SOLANA_CLUSTER), as the API sees it. */
const cluster = (): string => (env('VITE_SOLANA_CLUSTER') ?? 'devnet').trim().toLowerCase()

/** The public RPC of a test cluster: the deployed API's last resort when SOLANA_RPC_URL is unusable (never mainnet). */
export const PUBLIC_DEVNET_RPC = 'https://api.devnet.solana.com'

const HELIUS_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Common ways a URL setting gets pasted wrong, repaired without ever showing the value: a `NAME=` prefix, a bare
 * Helius API key (a UUID) instead of the Helius URL, or a URL without its https:// scheme.
 */
function repairRpcValue(name: string, raw: string): { value: string; warning?: string } {
  let v = raw
  const prefixed = /^[A-Z][A-Z0-9_]*\s*=\s*/.exec(v)
  if (prefixed) v = v.slice(prefixed[0].length).replace(/^(["'])([\s\S]*)\1$/, '$2').trim()
  if (HELIUS_KEY.test(v)) {
    const host = cluster() === 'mainnet-beta' ? 'mainnet.helius-rpc.com' : 'devnet.helius-rpc.com'
    return { value: `https://${host}/?api-key=${v}`, warning: `${name} holds a bare Helius API key: using the Helius ${cluster()} URL built from it (set the full https:// URL to silence this)` }
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]|$)/i.test(v)) {
    return { value: `https://${v}`, warning: `${name} has no scheme: using it as an https:// URL` }
  }
  return { value: v, warning: prefixed ? `${name} starts with a NAME= prefix: using the value after it` : undefined }
}

/** Why an RPC URL setting cannot be used, or undefined when it can. */
function rpcUrlProblem(name: string, value: string, deployed: boolean): string | undefined {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return `${name} is not a valid URL`
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${name} is not an http(s) URL`
  if (deployed && LOOPBACK_HOST.test(u.hostname)) return `${name} points to localhost (a deployment needs a reachable RPC)`
  return undefined
}

/**
 * The RPC the API reads the chain through (every tap, listing check, photo upload and order sync). SOLANA_RPC_URL is
 * the Helius devnet URL; it holds the API key, so its value is never shown, logged or put into a message. Locally it
 * falls back to VITE_RPC_URL, then the local validator. A deployment never uses VITE_RPC_URL (the browser Worker,
 * which refuses server requests) or 127.0.0.1 (the function itself). If SOLANA_RPC_URL is missing or unusable on a
 * devnet deployment, the API falls back to the public devnet RPC (rate limited, but the chip checks and the in-person
 * sale keep working) and /api/health says so in `warnings`; on mainnet it fails closed with 503 MISCONFIGURED.
 */
export function rpcSetting(): RpcSetting {
  const deployed = isDeployed()
  const own = urlSetting('SOLANA_RPC_URL')
  const fallback = (problem: string): RpcSetting =>
    deployed && cluster() === 'devnet'
      ? { url: PUBLIC_DEVNET_RPC, warning: `${problem}: using the public devnet RPC (${PUBLIC_DEVNET_RPC}, rate limited) until it is fixed` }
      : { problem }
  const raw = own ?? (deployed ? undefined : (urlSetting('VITE_RPC_URL') ?? 'http://127.0.0.1:8899'))
  if (!raw) return fallback('SOLANA_RPC_URL missing (required when deployed: the Helius devnet URL, never the browser Worker)')
  const name = own ? 'SOLANA_RPC_URL' : 'VITE_RPC_URL'
  const { value, warning } = repairRpcValue(name, raw)
  const problem = rpcUrlProblem(name, value, deployed)
  if (problem) return fallback(problem)
  return warning ? { url: value, warning } : { url: value }
}

/** rpcSetting's URL, or 503 MISCONFIGURED naming the setting. */
export function rpcUrl(): string {
  const s = rpcSetting()
  if (s.problem !== undefined) throw misconfigured(s.problem)
  return s.url
}

const ZERO16 = '00000000000000000000000000000000'

/**
 * Deployment SUN keys. `meta` (HALISI_K_META_HEX) is the SDMMetaReadKey shared by every chip; `file`
 * (HALISI_K_FILE_HEX) is the server-only AN10922 master from which each chip's own SDMFileReadKey is derived
 * (sun.ts chipKeys). The master never goes onto a chip, so it must differ from K_meta, which is on every chip.
 */
export function sunKeys(): SunKeys {
  const meta = env('HALISI_K_META_HEX')
  const file = env('HALISI_K_FILE_HEX')
  if (isDeployed() && (!meta || !file || /^0+$/.test(meta) || /^0+$/.test(file)))
    throw misconfigured('HALISI_K_META_HEX / HALISI_K_FILE_HEX must be set to non-zero keys')
  if (isDeployed() && meta!.toLowerCase() === file!.toLowerCase())
    throw misconfigured('HALISI_K_META_HEX and HALISI_K_FILE_HEX must differ (K_FILE is the per-chip master key)')
  return { meta: hexToBytes(meta ?? ZERO16, 16), file: hexToBytes(file ?? ZERO16, 16) }
}

export const usingDevKeys = (): boolean => !env('HALISI_K_META_HEX') || !env('HALISI_K_FILE_HEX')

export function staticSecret(): Buffer {
  const s = env('HALISI_STATIC_HMAC_SECRET')
  if (s) return Buffer.from(s, 'utf8')
  if (isDeployed()) throw misconfigured('HALISI_STATIC_HMAC_SECRET is not set')
  return Buffer.from('halisi-dev-static-secret', 'utf8')
}

/**
 * M-Pesa payments, PAYMENTS_MPESA=1 (also true / on / yes). Off by default: payments are wallet to wallet only (USDC on
 * Solana through buy_with_usdc, verified on chain), every /api/mpesa operation answers 503 MPESA_DISABLED and
 * /api/health says mode.mpesa 'off'. The M-Pesa code (mock and Daraja) stays as it is behind this flag, e.g. for an
 * M-Pesa-to-USDC on-ramp later: M-Pesa Send Money has no API a server could verify a payment with.
 */
export const mpesaEnabled = (): boolean => /^(1|true|on|yes)$/i.test(env('PAYMENTS_MPESA')?.trim() ?? '')

/** 503 MPESA_DISABLED unless PAYMENTS_MPESA=1 (mpesaEnabled). */
export function requireMpesa(): void {
  if (!mpesaEnabled()) throw new ApiError(503, 'MPESA_DISABLED', 'M-Pesa payments are turned off on this server. Pay with USDC from your Solana wallet.')
}

export const mpesaConfig = () => {
  const consumerKey = env('MPESA_CONSUMER_KEY')
  const consumerSecret = env('MPESA_CONSUMER_SECRET')
  const passkey = env('MPESA_PASSKEY')
  const callbackUrl = env('MPESA_CALLBACK_URL')
  const live = !!(consumerKey && consumerSecret && passkey && callbackUrl)
  return {
    live,
    consumerKey,
    consumerSecret,
    passkey,
    callbackUrl,
    callbackSecret: env('MPESA_CALLBACK_SECRET'),
    shortcode: env('MPESA_SHORTCODE') ?? '174379',
    base: env('MPESA_ENV') === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke',
  }
}

export const upstashConfig = () => {
  // Vercel's Upstash integration injects KV_REST_API_* names; a manual Upstash setup uses UPSTASH_*.
  const url = env('UPSTASH_REDIS_REST_URL') ?? env('KV_REST_API_URL')
  const token = env('UPSTASH_REDIS_REST_TOKEN') ?? env('KV_REST_API_TOKEN')
  return url && token ? { url, token } : null
}

/** Names of missing / unsafe settings (never values), for /api/health. */
export function configProblems(): string[] {
  const p: string[] = []
  const deployed = isDeployed()
  if (deployed) {
    try {
      sunKeys()
    } catch {
      p.push('HALISI_K_META_HEX / HALISI_K_FILE_HEX missing, all-zero or equal')
    }
    if (!env('HALISI_STATIC_HMAC_SECRET')) p.push('HALISI_STATIC_HMAC_SECRET missing')
    if (!upstashConfig()) p.push('Upstash Redis missing: UPSTASH_REDIS_REST_URL/_TOKEN or KV_REST_API_URL/_TOKEN (required when deployed)')
    if (!env('HALISI_TAP_VERIFIER_SECRET')) p.push('HALISI_TAP_VERIFIER_SECRET missing')
    if (!env('HALISI_PAYMENT_ORACLE_SECRET')) p.push('HALISI_PAYMENT_ORACLE_SECRET missing')
    if (!env('HALISI_APP_URL')) p.push('HALISI_APP_URL missing')
  }
  const rpc = rpcSetting()
  if (rpc.problem !== undefined && !offlineMode()) p.push(rpc.problem)
  const m = mpesaConfig()
  if (mpesaEnabled() && m.live && !m.callbackSecret) p.push('MPESA_CALLBACK_SECRET missing (required with live Daraja)')
  return p
}

export const e = env
