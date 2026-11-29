/**
 * Environment of the integrations (names only ever leave this file, never values). Each area picks its adapter:
 * an explicit selector (DELIVERY_PROVIDER, MESSAGING_PROVIDER, KYB_PROVIDER, PAYOUT_PROVIDER, SCAN3D_PROVIDER) wins; otherwise the
 * real provider when its keys are set, else the mock when the simulator is on, else 'off' (requests answer 503).
 * Payouts are never automatic: off unless PAYOUT_PROVIDER is set.
 */
import { e, mpesaConfig, simEnabled } from '../config.js'
import type { DeliveryKind, KybKind, MessagingKind, Mode, PayoutKind, Scan3dKind } from './types.js'

// ---- per-provider settings ----

/** Uber Direct (DaaS). UBER_DIRECT_ROBO_COURIER=1 adds the sandbox Robo Courier to every delivery. */
export const uberConfig = () => {
  const clientId = e('UBER_DIRECT_CLIENT_ID')
  const clientSecret = e('UBER_DIRECT_CLIENT_SECRET')
  const customerId = e('UBER_DIRECT_CUSTOMER_ID')
  if (!clientId || !clientSecret || !customerId) return null
  return { clientId, clientSecret, customerId, signingKey: e('UBER_DIRECT_WEBHOOK_SIGNING_KEY'), robo: e('UBER_DIRECT_ROBO_COURIER') === '1' }
}

/** Meta WhatsApp Cloud API. WHATSAPP_TEMPLATE_NAME: an approved UTILITY template with one body parameter ({{1}}). */
export const whatsappConfig = () => {
  const token = e('WHATSAPP_TOKEN')
  const phoneNumberId = e('WHATSAPP_PHONE_NUMBER_ID')
  if (!token || !phoneNumberId) return null
  return {
    token,
    phoneNumberId,
    graphVersion: e('WHATSAPP_GRAPH_VERSION') ?? 'v27.0',
    appSecret: e('WHATSAPP_APP_SECRET'),
    verifyToken: e('WHATSAPP_VERIFY_TOKEN'),
    templateName: e('WHATSAPP_TEMPLATE_NAME'),
    templateLang: e('WHATSAPP_TEMPLATE_LANG') ?? 'en',
  }
}

/** Africa's Talking SMS (AT_ENV=sandbox: messages appear only in AT's simulator). */
export const africasTalkingConfig = () => {
  const apiKey = e('AT_API_KEY')
  const username = e('AT_USERNAME')
  if (!apiKey || !username) return null
  const sandbox = (e('AT_ENV') ?? (username === 'sandbox' ? 'sandbox' : 'production')) === 'sandbox'
  return {
    apiKey,
    username,
    senderId: e('AT_SENDER_ID'),
    base: sandbox ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com',
  }
}

/** Smile ID business verification (legacy v1 KYB, sync endpoint). */
export const smileConfig = () => {
  const partnerId = e('SMILE_PARTNER_ID')
  const apiKey = e('SMILE_API_KEY')
  if (!partnerId || !apiKey) return null
  const sandbox = (e('SMILE_ENV') ?? 'sandbox') !== 'production'
  return { partnerId, apiKey, sandbox, base: sandbox ? 'https://testapi.smileidentity.com' : 'https://api.smileidentity.com' }
}

/** Dojah Kenya KYB lookup (Authorization: <secret> without "Bearer", AppId header). */
export const dojahConfig = () => {
  const appId = e('DOJAH_APP_ID')
  const secretKey = e('DOJAH_SECRET_KEY')
  if (!appId || !secretKey) return null
  return { appId, secretKey, base: (e('DOJAH_ENV') ?? 'sandbox') === 'production' ? 'https://api.dojah.io' : 'https://sandbox.dojah.io' }
}

/** Daraja B2C (seller payouts). Uses the M-Pesa consumer key and secret of mpesaConfig(). */
export const b2cConfig = () => {
  const m = mpesaConfig()
  const shortcode = e('MPESA_B2C_SHORTCODE')
  const initiatorName = e('MPESA_INITIATOR_NAME')
  const securityCredential = e('MPESA_SECURITY_CREDENTIAL')
  const resultUrl = e('MPESA_B2C_RESULT_URL')
  const timeoutUrl = e('MPESA_B2C_TIMEOUT_URL')
  if (!m.consumerKey || !m.consumerSecret || !shortcode || !initiatorName || !securityCredential || !resultUrl || !timeoutUrl) return null
  return { ...m, shortcode, initiatorName, securityCredential, resultUrl, timeoutUrl }
}

/**
 * The 3D scan service on Modal (modal/vggt_service.py). TAGIFI_3D_URL holds the owner's workspace name, so it never
 * leaves the server: not in responses, errors, logs or /api/health (which names the variables only). https only,
 * except a loopback host (a local stand-in).
 */
export const scan3dModalConfig = (): { base: string; secret: string } | null => {
  const url = e('TAGIFI_3D_URL')?.trim()
  const secret = e('TAGIFI_3D_SECRET')?.trim()
  if (!url || !secret) return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null
  if (u.search || u.hash || u.username || u.password) return null
  return { base: `${u.origin}${u.pathname}`.replace(/\/+$/, ''), secret }
}

/** Privy app id for access-token verification (the public VITE_ one is the same id). */
export const privyAppId = (): string | undefined => e('PRIVY_APP_ID') ?? e('VITE_PRIVY_APP_ID')

// ---- selection ----

interface Selection<K extends string> {
  mode: Mode<K>
  /** Why the selected provider cannot run (names only), or null. */
  problem: string | null
}

function select<K extends string>(
  envName: string,
  kinds: readonly K[],
  ready: Record<K, () => string | null>,
  auto: () => K | null,
  autoAllowed = true,
): Selection<K> {
  const raw = e(envName)?.trim().toLowerCase()
  if (raw === 'off') return { mode: 'off', problem: null }
  if (raw) {
    const k = kinds.find((x) => x === raw)
    if (!k) return { mode: 'off', problem: `${envName}=${raw} is not one of ${kinds.join(', ')}, off` }
    const missing = ready[k]()
    return missing ? { mode: 'off', problem: `${envName}=${k} but ${missing}` } : { mode: k, problem: null }
  }
  if (!autoAllowed) return { mode: 'off', problem: null }
  const k = auto()
  return { mode: k ?? 'off', problem: null }
}

const needSim = () => (simEnabled() ? null : 'the mock needs the simulator (HALISI_ENABLE_SIM=1)')

export function deliverySelection(): Selection<DeliveryKind> {
  return select<DeliveryKind>(
    'DELIVERY_PROVIDER',
    ['mock', 'uber', 'manual'],
    { mock: needSim, uber: () => (uberConfig() ? null : 'UBER_DIRECT_CLIENT_ID / UBER_DIRECT_CLIENT_SECRET / UBER_DIRECT_CUSTOMER_ID missing'), manual: () => null },
    () => (uberConfig() ? 'uber' : simEnabled() ? 'mock' : null),
  )
}

export function messagingSelection(): Selection<MessagingKind> {
  return select<MessagingKind>(
    'MESSAGING_PROVIDER',
    ['mock', 'whatsapp', 'africastalking'],
    {
      mock: needSim,
      whatsapp: () => (whatsappConfig() ? null : 'WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing'),
      africastalking: () => (africasTalkingConfig() ? null : 'AT_API_KEY / AT_USERNAME missing'),
    },
    () => (whatsappConfig() ? 'whatsapp' : africasTalkingConfig() ? 'africastalking' : simEnabled() ? 'mock' : null),
  )
}

export function kybSelection(): Selection<KybKind> {
  return select<KybKind>(
    'KYB_PROVIDER',
    ['mock', 'smileid', 'dojah'],
    {
      mock: needSim,
      smileid: () => (smileConfig() ? null : 'SMILE_PARTNER_ID / SMILE_API_KEY missing'),
      dojah: () => (dojahConfig() ? null : 'DOJAH_APP_ID / DOJAH_SECRET_KEY missing'),
    },
    () => (smileConfig() ? 'smileid' : dojahConfig() ? 'dojah' : simEnabled() ? 'mock' : null),
  )
}

/** Payouts move money: only with an explicit PAYOUT_PROVIDER (never chosen automatically). */
export function payoutSelection(): Selection<PayoutKind> {
  return select<PayoutKind>(
    'PAYOUT_PROVIDER',
    ['mock', 'daraja'],
    {
      mock: needSim,
      daraja: () => (b2cConfig() ? null : 'MPESA_B2C_SHORTCODE / MPESA_INITIATOR_NAME / MPESA_SECURITY_CREDENTIAL / MPESA_B2C_RESULT_URL / MPESA_B2C_TIMEOUT_URL (and the M-Pesa consumer key) missing'),
    },
    () => null,
    false,
  )
}

const SCAN3D_MODAL_MISSING = 'TAGIFI_3D_URL / TAGIFI_3D_SECRET missing, or TAGIFI_3D_URL is not an https URL'

/** 3D scans: Modal when TAGIFI_3D_URL and TAGIFI_3D_SECRET are set, else the mock when the simulator is on, else off. */
export function scan3dSelection(): Selection<Scan3dKind> {
  return select<Scan3dKind>(
    'SCAN3D_PROVIDER',
    ['modal', 'mock'],
    { modal: () => (scan3dModalConfig() ? null : SCAN3D_MODAL_MISSING), mock: needSim },
    () => (scan3dModalConfig() ? 'modal' : simEnabled() ? 'mock' : null),
  )
}

/** Each provider's mode, for /api/health (never secrets). */
export function integrationModes() {
  return {
    delivery: deliverySelection().mode,
    messaging: messagingSelection().mode,
    kyb: kybSelection().mode,
    payout: payoutSelection().mode,
    accounts: privyAppId() ? ('privy' as const) : ('off' as const),
    sponsor: !!e('HALISI_SPONSOR_SECRET'),
    scan3d: scan3dSelection().mode,
  }
}

/** Misconfigured selections (names only), merged into configProblems(). */
export function integrationProblems(): string[] {
  const p = [deliverySelection(), messagingSelection(), kybSelection(), payoutSelection(), scan3dSelection()].map((s) => s.problem).filter((x): x is string => !!x)
  if ((e('TAGIFI_3D_URL') || e('TAGIFI_3D_SECRET')) && !scan3dModalConfig() && !scan3dSelection().problem) p.push(SCAN3D_MODAL_MISSING)
  const wa = whatsappConfig()
  if (wa && !wa.appSecret) p.push('WHATSAPP_APP_SECRET missing (WhatsApp webhooks are refused without it)')
  if (deliverySelection().mode === 'uber' && !uberConfig()?.signingKey) p.push('UBER_DIRECT_WEBHOOK_SIGNING_KEY missing (Uber webhooks are refused; statuses come from polling)')
  return p
}
