/**
 * Uber Direct's delivery shapes, shared by the Uber adapter and the mock (which copies them, so one parser serves both
 * and the mock exercises it). Statuses: pending, pickup, pickup_complete, dropoff (courier_imminent ~1 min before the
 * door), delivered, canceled, returned.
 */
import type { Courier, DeliveryEvent, DeliveryInfo, DeliveryStatus } from '../types.js'

export function normalizeUberStatus(status: string, courierImminent = false): DeliveryStatus {
  switch (status) {
    case 'pending':
      return 'created'
    case 'pickup':
      return 'courier_assigned'
    case 'pickup_complete':
      return 'picked_up'
    case 'dropoff':
      return courierImminent ? 'at_door' : 'picked_up'
    case 'delivered':
      return 'delivered'
    case 'canceled':
    case 'cancelled':
      return 'cancelled'
    case 'returned':
      return 'returned'
    default:
      return 'created'
  }
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const s = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, 200) : undefined)

export function courierOf(v: unknown): Courier | undefined {
  const c = obj(v)
  const out: Courier = { name: s(c.name), phone: s(c.phone_number), vehicle: s(c.vehicle_type) ?? s(c.vehicle_make) }
  return out.name || out.phone ? out : undefined
}

/** The dropoff PIN in a delivery object (create / get), wherever this API version puts it. */
export function pinOf(d: Json): string | undefined {
  const candidates = [
    obj(obj(obj(d.dropoff).verification_requirements).pincode).value,
    obj(obj(d.verification_requirements).pincode).value,
    obj(obj(obj(d.dropoff).verification).pincode).value,
    obj(d.pincode).value,
  ]
  const pin = candidates.find((x) => typeof x === 'string' && /^\d{4,8}$/.test(x))
  return pin as string | undefined
}

/** A delivery object (create / get response) as DeliveryInfo. */
export function deliveryInfoOf(d: Json, now = Date.now()): DeliveryInfo {
  const status = s(d.status) ?? 'pending'
  const imminent = obj(d.dropoff).courier_imminent === true || d.courier_imminent === true
  return {
    ref: String(d.id ?? ''),
    status: normalizeUberStatus(status, status === 'dropoff' && imminent),
    providerStatus: status,
    trackingUrl: s(d.tracking_url),
    courier: courierOf(d.courier),
    pin: pinOf(d),
    at: now,
  }
}

/** A delivery_status webhook body (event.delivery_status) as a DeliveryEvent, or null for other event kinds. */
export function parseUberWebhook(raw: Buffer): DeliveryEvent | null {
  let j: Json
  try {
    j = obj(JSON.parse(raw.toString('utf8')))
  } catch {
    return null
  }
  const kind = s(j.kind)
  if (kind && kind !== 'event.delivery_status') return null
  const data = obj(j.data)
  const ref = s(j.delivery_id) ?? s(data.id)
  const status = s(j.status) ?? s(data.status)
  if (!ref || !status) return null
  const imminent = data.courier_imminent === true || obj(data.dropoff).courier_imminent === true
  return {
    ref,
    eventId: s(j.id) ?? `${ref}:${status}:${String(j.created ?? '')}:${imminent}`,
    status: normalizeUberStatus(status, status === 'dropoff' && imminent),
    providerStatus: status,
    courier: courierOf(data.courier),
    at: Date.now(),
  }
}
