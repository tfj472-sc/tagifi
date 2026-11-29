/**
 * Provider-neutral shapes of the integrations (delivery, messaging, KYB, payouts; 3D scans in scan3d/provider.ts). Each area has one interface and
 * several adapters; registry.ts picks the adapter from the environment. The shapes the app sees are in
 * shared/api-contract.ts (these re-use them where they are the same).
 */
import type {
  Courier,
  DeliveryKind,
  DeliveryStatus,
  KybKind,
  KybResult,
  MessagingKind,
  NotifyEvent,
  PayoutKind,
  PayoutRecord,
  Place,
  Scan3dKind,
  Scan3dStatus,
} from '../../../shared/api-contract.js'

export type { Courier, DeliveryKind, DeliveryStatus, KybKind, KybResult, MessagingKind, NotifyEvent, PayoutKind, PayoutRecord, Place, Scan3dKind, Scan3dStatus }

/** A provider as /api/health reports it: its kind, or 'off' (not configured; its requests answer 503). */
export type Mode<K extends string> = K | 'off'

// ---- delivery ----

export interface DeliveryQuote {
  quoteId?: string
  feeKes: number
  expiresAt: number // unix ms
  etaMin?: number
}

/** A delivery as the provider reports it. `pin` is the dropoff PIN; the order keeps it secret until payment. */
export interface DeliveryInfo {
  ref: string
  status: DeliveryStatus
  /** The provider's own status word (Uber: pending, pickup, pickup_complete, dropoff, delivered, canceled, returned). */
  providerStatus: string
  trackingUrl?: string
  courier?: Courier
  pin?: string
  at: number // unix ms
}

/** A status event from a provider's webhook, after its signature was verified. */
export interface DeliveryEvent {
  ref: string
  eventId: string
  status: DeliveryStatus
  providerStatus: string
  courier?: Courier
  at: number
}

export interface DeliveryCreate {
  orderId: string
  quoteId?: string
  pickup: Place
  dropoff: Place
  item: { name: string; valueKes: number }
  /** Manual adapter: the courier the seller booked elsewhere (Bolt Send, Uber Courier, a rider). */
  courier?: Courier & { trackingUrl?: string }
  trackingUrl: string
}

export interface DeliveryProvider {
  kind: DeliveryKind
  quote(q: { pickup: Place; dropoff: Place; valueKes: number }): Promise<DeliveryQuote>
  create(o: DeliveryCreate): Promise<DeliveryInfo>
  get(ref: string): Promise<DeliveryInfo>
  cancel(ref: string, reason: string): Promise<void>
  /** Hand-over done (mock and manual: the courier enters the dropoff PIN after payment). */
  complete?(ref: string, pin?: string): Promise<DeliveryInfo>
  /** Manual adapter (and the mock's refusal path): set the status by hand. */
  setStatus?(ref: string, status: DeliveryStatus): Promise<DeliveryInfo>
  /** Mock only (simulator): jump to the next step. */
  advance?(ref: string): Promise<DeliveryInfo>
  /** Whether the webhook's signature header matches the raw body (constant time). */
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>): boolean
  /** The status event in a verified webhook body, or null when it carries none we use. */
  parseWebhook(raw: Buffer): DeliveryEvent | null
}

// ---- messaging ----

export interface OutMessage {
  /** E.164, +2547XXXXXXXX. */
  to: string
  event: NotifyEvent
  text: string
  /** The recipient's account (Privy user id), for their in-app inbox. */
  userId?: string
  orderId?: string
}

export interface SentMessage {
  id: string
  provider: MessagingKind
  status: 'simulated' | 'accepted' | 'failed'
  error?: string
}

export interface MessagingProvider {
  kind: MessagingKind
  send(m: OutMessage): Promise<SentMessage>
}

// ---- KYB ----

export interface KybRequest {
  jobId: string
  userId: string
  registrationNumber: string
  companyName: string
  postalCode?: string
  postalAddress?: string
}

export interface KybProvider {
  kind: KybKind
  verify(r: KybRequest): Promise<KybResult>
}

// ---- payouts (M-Pesa B2C to the seller) ----

export interface PayoutRequest {
  orderId: string
  /** 2547XXXXXXXX */
  phone: string
  amountKes: number
  remarks: string
}

export interface PayoutProvider {
  kind: PayoutKind
  send(r: PayoutRequest): Promise<PayoutRecord>
}
