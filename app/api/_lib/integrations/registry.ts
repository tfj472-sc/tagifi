/**
 * The adapter of each area, from integrations/config.ts's selection. Requests to an area that is 'off' answer 503
 * with a clear code; messaging is best effort instead (messagingProvider() is null when off and nothing is sent).
 */
import { ApiError } from '../util.js'
import { deliverySelection, kybSelection, messagingSelection, payoutSelection, scan3dSelection } from './config.js'
import { manualDelivery } from './delivery/manual.js'
import { mockDelivery } from './delivery/mock.js'
import { uberDelivery } from './delivery/uber.js'
import { dojahKyb } from './kyb/dojah.js'
import { mockKyb } from './kyb/mock.js'
import { smileKyb } from './kyb/smileid.js'
import { africasTalkingMessaging } from './messaging/africastalking.js'
import { mockMessaging } from './messaging/mock.js'
import { whatsappMessaging } from './messaging/whatsapp.js'
import { darajaPayout, mockPayout } from './payments/payout.js'
import { mockScan3d } from './scan3d/mock.js'
import { modalScan3d } from './scan3d/modal.js'
import type { Scan3dProvider } from './scan3d/provider.js'
import type { DeliveryKind, DeliveryProvider, KybProvider, MessagingProvider, PayoutProvider, Scan3dKind } from './types.js'

const DELIVERY: Record<DeliveryKind, DeliveryProvider> = { mock: mockDelivery, uber: uberDelivery, manual: manualDelivery }

/**
 * The delivery adapter for a booking: 'manual' is always allowed (it needs no keys); any other request must be the
 * server's selection (/api/health mode.delivery). No request: the selection.
 */
export function deliveryProvider(requested?: DeliveryKind): DeliveryProvider {
  if (requested === 'manual') return manualDelivery
  const sel = deliverySelection().mode
  if (sel === 'off') throw new ApiError(503, 'DELIVERY_DISABLED', 'No courier service is configured on this server. Book a courier yourself (provider "manual").')
  if (requested && requested !== sel) throw new ApiError(503, 'DELIVERY_DISABLED', `Courier service "${requested}" is not available on this server (it uses "${sel}")`)
  return DELIVERY[sel]
}

/** The adapter that owns an existing delivery (by the kind stored with it). */
export const deliveryAdapter = (kind: DeliveryKind): DeliveryProvider => DELIVERY[kind]

export function messagingProvider(): MessagingProvider | null {
  const m = messagingSelection().mode
  return m === 'mock' ? mockMessaging : m === 'whatsapp' ? whatsappMessaging : m === 'africastalking' ? africasTalkingMessaging : null
}

export function kybProvider(): KybProvider {
  const m = kybSelection().mode
  if (m === 'off') throw new ApiError(503, 'KYB_DISABLED', 'Business verification is not configured on this server (KYB_PROVIDER)')
  return m === 'mock' ? mockKyb : m === 'smileid' ? smileKyb : dojahKyb
}

/** null when payouts are off (the default). */
export function payoutProvider(): PayoutProvider | null {
  const m = payoutSelection().mode
  return m === 'mock' ? mockPayout : m === 'daraja' ? darajaPayout : null
}

// ---- 3D scans ----

let scan3dOverride: Scan3dProvider | null = null

/** Tests: use this adapter instead of the selection (and for scans stored with its kind). Null restores it. */
export function setScan3dProviderOverride(p: Scan3dProvider | null): void {
  scan3dOverride = p
}

/** The adapter for a new scan (/api/health mode.scan3d). 503 SCAN3D_DISABLED when off. */
export function scan3dProvider(): Scan3dProvider {
  if (scan3dOverride) return scan3dOverride
  const m = scan3dSelection().mode
  if (m === 'off') throw new ApiError(503, 'SCAN3D_DISABLED', '3D scans are not available on this server')
  return m === 'modal' ? modalScan3d : mockScan3d
}

/** The adapter that owns an existing scan (by the kind stored with it). */
export const scan3dAdapter = (kind: Scan3dKind): Scan3dProvider =>
  scan3dOverride?.kind === kind ? scan3dOverride : kind === 'modal' ? modalScan3d : mockScan3d
