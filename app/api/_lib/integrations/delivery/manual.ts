/**
 * Manual courier: the seller books one outside TagiFi (Bolt Send, Uber Courier, their own rider; none has a delivery
 * API) and enters the service, the rider's name and phone and an optional tracking link. The status moves by hand: the
 * seller in the app, or the courier through the courier link (picked up, at the door, delivered, returned). Needs no
 * keys, so it is always available.
 */
import { randomBytes } from 'node:crypto'
import { getStore } from '../../store.js'
import { ApiError } from '../../util.js'
import type { Courier, DeliveryInfo, DeliveryProvider, DeliveryStatus } from '../types.js'

const TTL = 14 * 24 * 3600
const key = (ref: string) => `dlv-manual:${ref}`

interface ManualDelivery {
  ref: string
  courier: Courier
  trackingUrl?: string
  status: DeliveryStatus
  at: number
}

const info = (d: ManualDelivery): DeliveryInfo => ({
  ref: d.ref,
  status: d.status,
  providerStatus: d.status,
  trackingUrl: d.trackingUrl,
  courier: d.courier,
  at: d.at,
})

async function load(ref: string): Promise<ManualDelivery> {
  const d = await getStore().get<ManualDelivery>(key(ref))
  if (!d) throw new ApiError(404, 'NOT_FOUND', 'Unknown delivery')
  return d
}

/** The order of the manual statuses: a hand update may only move forward (or close the delivery). */
const RANK: Record<DeliveryStatus, number> = { created: 0, courier_assigned: 1, picked_up: 2, at_door: 3, delivered: 4, cancelled: 4, returned: 4, failed: 4 }

export const manualDelivery: DeliveryProvider = {
  kind: 'manual',
  async quote() {
    // The seller pays the courier directly; TagiFi does not know the fee.
    return { feeKes: 0, expiresAt: Date.now() + 60 * 60_000 }
  },
  async create(o) {
    const c = o.courier
    if (!c?.service && !c?.name) throw new ApiError(400, 'BAD_REQUEST', 'A manual delivery needs the courier service or the rider name')
    const d: ManualDelivery = {
      ref: `man_${randomBytes(9).toString('base64url')}`,
      courier: { service: c.service?.slice(0, 40), name: c.name?.slice(0, 60), phone: c.phone, vehicle: c.vehicle?.slice(0, 40) },
      trackingUrl: c.trackingUrl,
      status: 'courier_assigned',
      at: Date.now(),
    }
    await getStore().set(key(d.ref), d, TTL)
    return info(d)
  },
  async get(ref) {
    return info(await load(ref))
  },
  async cancel(ref) {
    await this.setStatus!(ref, 'cancelled')
  },
  async complete(ref) {
    return this.setStatus!(ref, 'delivered')
  },
  async setStatus(ref, status) {
    const d = await load(ref)
    if (RANK[d.status] >= 4 && d.status !== status) throw new ApiError(409, 'ORDER_STATE', 'This delivery is closed')
    if (RANK[status] < RANK[d.status]) return info(d)
    d.status = status
    d.at = Date.now()
    await getStore().set(key(ref), d, TTL)
    return info(d)
  },
  verifyWebhook: () => false,
  parseWebhook: () => null,
}
