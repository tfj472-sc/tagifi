/**
 * Uber Direct (DaaS: https://api.uber.com/v1/customers/{UBER_DIRECT_CUSTOMER_ID}/...). OAuth client credentials
 * (scope eats.deliveries); tokens last 30 days and minting is limited to 100 per hour, so one token is cached in the
 * store (and in memory) until a day before it expires. Every delivery asks for a dropoff PIN
 * (dropoff_verification.pincode): the courier cannot finish without it, and TagiFi shows it only after payment. With
 * UBER_DIRECT_ROBO_COURIER=1 (sandbox) Uber's Robo Courier runs the delivery in 30-second steps. Webhooks:
 * x-uber-signature = hex HMAC-SHA256(raw body, UBER_DIRECT_WEBHOOK_SIGNING_KEY).
 *
 * Not verified against a live account (Kenya sandbox access is unconfirmed): addresses are Uber's JSON-string format
 * with lat/lng, phones E.164, amounts in cents.
 */
import { getStore } from '../../store.js'
import { ApiError } from '../../util.js'
import { uberConfig } from '../config.js'
import type { DeliveryProvider, Place } from '../types.js'
import { headerValue, verifyHmacHex } from '../webhook.js'
import { deliveryInfoOf, parseUberWebhook } from './uber-shape.js'

const AUTH_URL = 'https://auth.uber.com/oauth/v2/token'
const API = 'https://api.uber.com/v1/customers'
const TOKEN_KEY = 'uber-token'

type UberConfig = NonNullable<ReturnType<typeof uberConfig>>
let memToken: { token: string; exp: number } | null = null

function cfg(): UberConfig {
  const c = uberConfig()
  if (!c) throw new ApiError(503, 'DELIVERY_DISABLED', 'Uber Direct is not configured (UBER_DIRECT_CLIENT_ID / _SECRET / _CUSTOMER_ID)')
  return c
}

/** Tests: forget the in-memory token. */
export const resetUberToken = () => {
  memToken = null
}

async function token(c: UberConfig): Promise<string> {
  const now = Date.now()
  if (memToken && memToken.exp > now) return memToken.token
  const store = getStore()
  const cached = await store.get<{ token: string; exp: number }>(TOKEN_KEY)
  if (cached && cached.exp > now) return (memToken = cached).token
  const r = await fetch(AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials', scope: 'eats.deliveries' }),
    signal: AbortSignal.timeout(15000),
  })
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
  if (!r.ok || !j.access_token) throw new ApiError(502, 'DELIVERY_ERROR', 'Uber Direct authentication failed')
  // keep it until a day before it expires (expires_in is 30 days)
  const ttl = Math.max(60, (j.expires_in ?? 2_592_000) - 86_400)
  memToken = { token: j.access_token, exp: now + ttl * 1000 }
  await store.set(TOKEN_KEY, memToken, ttl)
  return j.access_token
}

async function call(c: UberConfig, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> {
  const r = await fetch(`${API}/${encodeURIComponent(c.customerId)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(c)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (r.status === 401) resetUberToken()
  if (!r.ok) throw new ApiError(502, 'DELIVERY_ERROR', `Uber Direct refused the request: ${String(j.code ?? j.message ?? r.status).slice(0, 120)}`)
  return j
}

/** Uber's structured address, as the JSON string its API expects. Nairobi addresses rarely have zip codes. */
const address = (p: Place): string =>
  JSON.stringify({ street_address: [p.address.slice(0, 200)], city: 'Nairobi', state: 'Nairobi County', zip_code: '00100', country: 'KE' })

const coords = (prefix: 'pickup' | 'dropoff', p: Place) =>
  p.lat !== undefined && p.lng !== undefined ? { [`${prefix}_latitude`]: p.lat, [`${prefix}_longitude`]: p.lng } : {}

export const uberDelivery: DeliveryProvider = {
  kind: 'uber',
  async quote({ pickup, dropoff, valueKes }) {
    const c = cfg()
    const j = await call(c, 'POST', '/delivery_quotes', {
      pickup_address: address(pickup),
      dropoff_address: address(dropoff),
      ...coords('pickup', pickup),
      ...coords('dropoff', dropoff),
      pickup_phone_number: pickup.phone,
      dropoff_phone_number: dropoff.phone,
      manifest_total_value: valueKes * 100,
    })
    const expires = typeof j.expires === 'string' ? Date.parse(j.expires) : NaN
    return {
      quoteId: typeof j.id === 'string' ? j.id : undefined,
      feeKes: Math.round(Number(j.fee ?? 0) / 100),
      expiresAt: Number.isFinite(expires) ? expires : Date.now() + 15 * 60_000,
      etaMin: typeof j.duration === 'number' ? j.duration : undefined,
    }
  },
  async create(o) {
    const c = cfg()
    const j = await call(c, 'POST', '/deliveries', {
      quote_id: o.quoteId,
      external_id: o.orderId,
      pickup_name: (o.pickup.name ?? 'TagiFi seller').slice(0, 60),
      pickup_address: address(o.pickup),
      pickup_phone_number: o.pickup.phone,
      ...coords('pickup', o.pickup),
      pickup_notes: o.pickup.notes?.slice(0, 200),
      dropoff_name: (o.dropoff.name ?? 'TagiFi buyer').slice(0, 60),
      dropoff_address: address(o.dropoff),
      dropoff_phone_number: o.dropoff.phone,
      ...coords('dropoff', o.dropoff),
      dropoff_notes: `Pay on handover: the buyer scans the chip and pays before taking the item. ${o.dropoff.notes ?? ''}`.slice(0, 280),
      manifest_items: [{ name: o.item.name.slice(0, 60), quantity: 1, size: 'small', price: o.item.valueKes * 100 }],
      manifest_total_value: o.item.valueKes * 100,
      dropoff_verification: { pincode: { enabled: true } },
      undeliverable_action: 'return',
      ...(c.robo ? { test_specifications: { robo_courier_specification: { mode: 'auto' } } } : {}),
    })
    const d = deliveryInfoOf(j)
    if (!d.ref) throw new ApiError(502, 'DELIVERY_ERROR', 'Uber Direct returned no delivery id')
    return d
  },
  async get(ref) {
    return deliveryInfoOf(await call(cfg(), 'GET', `/deliveries/${encodeURIComponent(ref)}`))
  },
  async cancel(ref) {
    await call(cfg(), 'POST', `/deliveries/${encodeURIComponent(ref)}/cancel`, {})
  },
  verifyWebhook(raw, headers) {
    const key = uberConfig()?.signingKey
    return verifyHmacHex(raw, headerValue(headers, 'x-uber-signature') ?? headerValue(headers, 'x-postmates-signature'), key)
  },
  parseWebhook: parseUberWebhook,
}
