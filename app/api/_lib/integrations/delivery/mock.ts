/**
 * Simulated courier, shaped like Uber Direct with its sandbox Robo Courier: one status step every MOCK_DELIVERY_STEP_SECS
 * (default 30 s), computed lazily from the record in the store when someone reads it (no cron, works on serverless):
 *   pending -> pickup (courier assigned) -> pickup_complete -> dropoff -> dropoff + courier_imminent (at the door)
 * and then it waits at the door until the hand-over: complete(ref, pin) with the 4-digit dropoff PIN, which the order
 * reveals only after payment. Webhooks have Uber's body and an x-mock-signature header (hex HMAC-SHA256 of the raw
 * body under a key derived from the oracle secret), so the webhook path is the same as Uber's. Simulator only.
 */
import { randomBytes, randomInt } from 'node:crypto'
import { e, simEnabled } from '../../config.js'
import { derivedSecret } from '../../keys.js'
import { getStore } from '../../store.js'
import { ApiError } from '../../util.js'
import type { DeliveryInfo, DeliveryProvider, DeliveryStatus } from '../types.js'
import { headerValue, hmacHex, verifyHmacHex } from '../webhook.js'
import { deliveryInfoOf, parseUberWebhook } from './uber-shape.js'

const TTL = 14 * 24 * 3600
const key = (ref: string) => `dlv-mock:${ref}`

export const stepMs = (): number => {
  const v = Number(e('MOCK_DELIVERY_STEP_SECS') ?? 30)
  return (Number.isFinite(v) && v >= 1 ? v : 30) * 1000
}

/** The steps before the door, in Uber's words. Index = whole steps elapsed. */
const STEPS: Array<{ status: string; imminent?: boolean }> = [
  { status: 'pending' },
  { status: 'pickup' },
  { status: 'pickup_complete' },
  { status: 'dropoff' },
  { status: 'dropoff', imminent: true },
]

export interface MockDelivery {
  id: string
  orderId: string
  createdAt: number
  /** Fast-forward (advance): added to the elapsed time. */
  shiftMs: number
  pin: string
  trackingUrl: string
  /** Set by complete / cancel / setStatus; overrides the timeline. */
  final?: { status: 'delivered' | 'canceled' | 'returned'; at: number }
  /** Manual override of the step (setStatus picked_up / at_door). */
  forced?: number
}

export const mockWebhookKey = (): Buffer => derivedSecret('paymentOracle', 'HALISI-MOCK-DELIVERY')

function requireMock(): void {
  if (!simEnabled()) throw new ApiError(503, 'DELIVERY_DISABLED', 'The simulated courier needs the simulator (HALISI_ENABLE_SIM=1)')
}

/** Uber-shaped delivery object of the record, at `now`. */
export function mockDeliveryObject(d: MockDelivery, now = Date.now()) {
  const idx = Math.max(d.forced ?? 0, Math.min(STEPS.length - 1, Math.floor((now - d.createdAt + d.shiftMs) / stepMs())))
  const step = d.final ? { status: d.final.status, imminent: false } : STEPS[idx]
  const assigned = idx >= 1 || d.final?.status === 'delivered'
  return {
    id: d.id,
    status: step.status,
    tracking_url: d.trackingUrl,
    courier_imminent: !!step.imminent,
    courier: assigned ? { name: 'Robo Courier (simulated)', phone_number: '+254700000000', vehicle_type: 'motorbike' } : undefined,
    dropoff: { courier_imminent: !!step.imminent, verification_requirements: { pincode: { enabled: true, value: d.pin } } },
  }
}

async function load(ref: string): Promise<MockDelivery> {
  const d = await getStore().get<MockDelivery>(key(ref))
  if (!d) throw new ApiError(404, 'NOT_FOUND', 'Unknown delivery')
  return d
}

const info = (d: MockDelivery): DeliveryInfo => deliveryInfoOf(mockDeliveryObject(d))

const STEP_OF: Partial<Record<DeliveryStatus, number>> = { courier_assigned: 1, picked_up: 2, at_door: 4 }

export const mockDelivery: DeliveryProvider = {
  kind: 'mock',
  async quote({ valueKes }) {
    requireMock()
    // Flat simulated fee: 250 KES plus 1 % of the item value, capped at 600.
    return { quoteId: `dqt_mock_${randomBytes(6).toString('hex')}`, feeKes: Math.min(600, 250 + Math.round(valueKes / 100)), expiresAt: Date.now() + 15 * 60_000, etaMin: 4 * Math.ceil(stepMs() / 60_000) }
  },
  async create(o) {
    requireMock()
    const d: MockDelivery = {
      id: `del_mock_${randomBytes(9).toString('base64url')}`,
      orderId: o.orderId,
      createdAt: Date.now(),
      shiftMs: 0,
      pin: String(randomInt(0, 10000)).padStart(4, '0'),
      trackingUrl: o.trackingUrl,
    }
    await getStore().set(key(d.id), d, TTL)
    return info(d)
  },
  async get(ref) {
    requireMock()
    return info(await load(ref))
  },
  async cancel(ref) {
    requireMock()
    const d = await load(ref)
    if (!d.final) {
      d.final = { status: 'canceled', at: Date.now() }
      await getStore().set(key(ref), d, TTL)
    }
  },
  async complete(ref, pin) {
    requireMock()
    const d = await load(ref)
    if (d.final?.status === 'delivered') return info(d)
    if (d.final) throw new ApiError(409, 'ORDER_STATE', 'This delivery is closed')
    if (!pin || pin !== d.pin) throw new ApiError(403, 'BAD_PIN', 'Wrong dropoff PIN')
    d.final = { status: 'delivered', at: Date.now() }
    await getStore().set(key(ref), d, TTL)
    return info(d)
  },
  async setStatus(ref, status) {
    requireMock()
    const d = await load(ref)
    if (status === 'returned' || status === 'cancelled') d.final = { status: status === 'returned' ? 'returned' : 'canceled', at: Date.now() }
    else if (status === 'delivered') d.final = { status: 'delivered', at: Date.now() }
    else if (STEP_OF[status] !== undefined) d.forced = Math.max(d.forced ?? 0, STEP_OF[status]!)
    await getStore().set(key(ref), d, TTL)
    return info(d)
  },
  async advance(ref) {
    requireMock()
    const d = await load(ref)
    const step = stepMs()
    const idx = Math.floor((Date.now() - d.createdAt + d.shiftMs) / step)
    if (!d.final && idx < STEPS.length - 1) d.shiftMs = (idx + 1) * step - (Date.now() - d.createdAt) + 1
    await getStore().set(key(ref), d, TTL)
    return info(d)
  },
  verifyWebhook(raw, headers) {
    return simEnabled() && verifyHmacHex(raw, headerValue(headers, 'x-mock-signature'), mockWebhookKey())
  },
  parseWebhook: parseUberWebhook,
}

/** A signed mock webhook (tests, and a simulator "send event"): body and its x-mock-signature. */
export function signMockWebhook(body: unknown): { raw: Buffer; signature: string } {
  const raw = Buffer.from(JSON.stringify(body))
  return { raw, signature: hmacHex(mockWebhookKey(), raw) }
}
