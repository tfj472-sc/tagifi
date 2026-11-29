/**
 * The contract between the app (app/src) and the API (app/api): request and response bodies of every endpoint and the
 * error codes the API can send. Types only, so both sides import it with `import type` and nothing of it reaches a
 * bundle or a serverless function at run time. The API's handlers return values that `satisfies` these types and its
 * ApiError only takes an ApiErrorCode, so a change on one side that the other side does not know about fails the
 * typecheck (`pnpm --filter app typecheck` checks both tsconfigs).
 *
 * Runtime values the two sides share (attestation offsets, photo limits, the hand-off time) are still copies, each
 * checked by a test (test/api.test.ts, test/photo.test.ts); see docs/REFACTORING.md for moving them here too.
 */

/** A signed attestation: base64 message and Ed25519 signature, base58 signer public key. */
export interface Attestation {
  message: string
  signature: string
  pubkey: string
}

/**
 * The tap message's action byte, by name (0 Register, 1 Transfer, 2 Buy, 3 Check, 4 Sell). Sell is the seller's tap
 * that arms a sale (list_for_sale needs it, actor = the owner); Buy is the buyer's tap that pays.
 */
export type TapAction = 'Register' | 'Transfer' | 'Buy' | 'Check' | 'Sell'

// ---- POST /api/tap ----

export interface TapRequest {
  /** A chip URL, a hash-routed app URL or the bare chip query string (picc+cmac or uid+sig). */
  url?: string
  picc?: string
  cmac?: string
  uid?: string
  sig?: string
  action: TapAction
  /** Item PDA the chip must belong to (ITEM_MISMATCH otherwise). */
  item?: string
  /**
   * The wallet that taps (Check: optional), becomes the owner (Register, Transfer, Buy) or sells (Sell: must be the
   * item's current owner, NOT_OWNER otherwise).
   */
  actor?: string
}

export interface TapResponse {
  chipHash: string
  counter: number
  /** NTAG 424 DNA (SUN), real or virtual; false for a plain (clonable) sticker. */
  secure: boolean
  /** A simulator chip (UID prefix 0xFE). */
  virtual: boolean
  /** Item PDA of the chip. */
  item: string
  /** Whether the item is registered on-chain (false when the RPC is offline). */
  exists: boolean
  onChainLastCounter: number | null
  attestation: Attestation
}

// ---- simulator: /api/sim/chips, /api/sim/tap, /api/static/sign ----

export interface SimChip {
  uid: string
  label: string
  chipHash: string
  virtual: true
  createdAt: number
}

export interface SimTapResponse {
  url: string
  picc: string
  cmac: string
  counter: number
  uid: string
}

export interface StaticSignResponse {
  url: string
  uid: string
  sig: string
  secure: false
}

/**
 * POST /api/sim?op=qr: the next tap URL of a virtual chip, to show as a QR code on the seller's screen (no NFC sticker
 * needed). The buyer scans it with the phone camera and TagiFi opens exactly as when tapping a real chip. Simulator
 * only, same rules as POST /api/sim?op=tap (any virtual chip; `item`, when given, must be that chip's item:
 * ITEM_MISMATCH). Each call issues a new counter. Rate limit: 30 per minute per IP (one every 20 s per screen, plus
 * one right after each scan).
 */
export interface SimQrRequest {
  uid: string
  /** Item PDA the virtual chip must belong to. */
  item?: string
}

export interface SimQrResponse extends SimTapResponse {
  /** unix ms when this URL was issued. */
  issuedAt: number
  /** Ask for a new QR after this long (20 000 ms), or sooner as soon as qr-status says `consumed`. */
  refreshMs: number
  /** Poll GET /api/sim?op=qr-status this often while the QR is on screen (2 500 ms). */
  statusPollMs: number
}

/**
 * GET /api/sim?op=qr-status&uid=<hex>&counter=<n>: whether the virtual tap (uid, counter) shown as a QR was used, so
 * the seller's screen can switch to a new QR right after a scan. Simulator only. Rate limit: 120 per minute per IP.
 */
export interface SimQrStatusResponse {
  uid: string
  counter: number
  /** The tap URL with this counter can no longer start a check: it (or a later tap of the chip) was scanned. Show a new QR. */
  consumed: boolean
  /** A later tap URL of this chip was issued (it may not be scanned yet). */
  superseded: boolean
  /** Highest counter used so far (check or action), null when none. */
  lastUsed: number | null
  /** Highest counter issued so far, null when none. */
  lastIssued: number | null
}

// ---- WhatsApp click-to-chat: GET /api/account?op=contact, GET /api/orders?op=contact ----

/**
 * A WhatsApp click-to-chat link to the other side of a sale. Opt-in: only for someone who turned on `whatsappOptIn`
 * in their profile, and only for their counterpart. Nothing is relayed: the link opens WhatsApp with a prefilled
 * message. The phone number is never sent on its own, only inside `url` (wa.me needs it). Every "no" is the same
 * `{ available: false }`, so a caller cannot tell whether a wallet has a TagiFi profile.
 */
export interface ContactResponse {
  available: boolean
  /** https://wa.me/<digits>?text=<prefilled message>. */
  url?: string
  /** The prefilled message (item name and the TagiFi item or order link). */
  text?: string
  /** The person's TagiFi display name. */
  name?: string
  /** Who the link reaches. */
  with?: 'buyer' | 'seller'
}

// ---- GET /api/health ----

export interface HealthResponse {
  /**
   * mpesa: 'sandbox' whenever Daraja keys are set (also with MPESA_ENV=production). The other providers: the adapter in
   * use, or 'off' (not configured: their requests answer 503). Never secrets.
   */
  mode: {
    /**
     * 'off' (the default): payments are wallet to wallet only (USDC on Solana, buy_with_usdc) and every /api/mpesa
     * operation answers 503 MPESA_DISABLED. PAYMENTS_MPESA=1 turns M-Pesa on again (mock or Daraja sandbox).
     */
    mpesa: 'mock' | 'sandbox' | 'off'
    store: 'memory' | 'upstash'
    delivery: DeliveryKind | 'off'
    messaging: MessagingKind | 'off'
    kyb: KybKind | 'off'
    /** Seller payouts (M-Pesa B2C): off unless PAYOUT_PROVIDER is set. */
    payout: PayoutKind | 'off'
    /** Accounts: Privy access-token verification (PRIVY_APP_ID or VITE_PRIVY_APP_ID set). */
    accounts: 'privy' | 'off'
    /** Devnet SOL top-ups for new wallets (HALISI_SPONSOR_SECRET set). */
    sponsor: boolean
    /** 3D scans: modal (TAGIFI_3D_URL + TAGIFI_3D_SECRET), mock (simulator), or off (3d-start answers 503). */
    scan3d: Scan3dKind | 'off'
  }
  tapVerifier: string | null
  paymentOracle: string | null
  program: string
  sim: boolean
  deployed: boolean
  /**
   * Where profiles, orders and business applications live: 'postgres' (Supabase, POSTGRES_URL set) or 'kv' (the Redis
   * store, mode.store). For Postgres: ok when a `select 1` answered within 2 s and the schema is migrated; latencyMs of
   * that query; schemaVersion applied; code when not ok (DB_TIMEOUT, DB_UNREACHABLE, DB_AUTH, DB_TLS, DB_BUSY,
   * DB_NOT_FOUND, DB_CONFIG, DB_MIGRATION or DB_ERROR). Cached about 30 s per instance. Never hosts or messages.
   */
  db: { kind: 'postgres' | 'kv'; ok: boolean; latencyMs?: number; schemaVersion?: number; code?: string }
  /**
   * The server's own Solana RPC (SOLANA_RPC_URL), which every tap, listing check, photo upload and order sync reads the
   * chain through: ok when a `getSlot` answered within 2.5 s; latencyMs of that call; code when not ok (MISCONFIGURED:
   * the setting is missing or not a usable URL, named in `problems`; RPC_UNAVAILABLE: the request failed; RPC_ERROR: the
   * RPC answered with an error); detail a short code only (ECONNREFUSED, ENOTFOUND, ERR_INVALID_URL, TIMEOUT, HTTP_403,
   * ...). offline with HALISI_OFFLINE=1 (local only: no RPC calls). Cached about 30 s per instance. Never the URL.
   */
  rpc: { ok: boolean; latencyMs?: number; code?: 'MISCONFIGURED' | 'RPC_UNAVAILABLE' | 'RPC_ERROR'; detail?: string; offline?: boolean }
  /** Missing / unsafe settings (names only). The API refuses the affected requests while this is non-empty. */
  problems: string[]
  warnings: string[]
}

// ---- M-Pesa: POST /api/mpesa/stk, GET /api/mpesa/status ----

export interface StkRequest {
  sale: string
  buyer: string
  phone: string
  amountKes: number
  /** The buyer's fresh Buy tap attestation for this sale's item. */
  tap: Attestation
}

export interface StkResponse {
  checkoutRequestId: string
  mock: boolean
}

export interface MpesaStatusResponse {
  status: 'pending' | 'paid' | 'failed'
  mock: boolean
  sale: string
  buyer: string
  amountKes: number
  receipt?: string
  reason?: string
  /** The payment oracle's attestation, once paid (signed fresh on every poll). */
  attestation?: Attestation
  /** When the STK push was sent (ms): an order accepts only a payment started for its own listing. */
  startedAt?: number
}

// ---- photos: GET /api/photo?item= (image bytes), POST /api/photo ----

export interface PhotoUploadRequest {
  item: string
  /** data:image/jpeg;base64,... or data:image/webp;base64,... */
  image: string
  /** unix ms, signed */
  ts: number
  signer: string
  /** base64 Ed25519 signature over photoMessage(item, sha256, ts) */
  signature: string
}

export interface PhotoUploadResponse {
  sha256: string
}

// ---- 3D scans: /api/photo?op=3d-start | 3d-status | 3d-model (same serverless function as photos) ----

/** Which 3D scan service the API uses (/api/health mode.scan3d): modal (VGGT on Modal) or mock (simulator only). */
export type Scan3dKind = 'modal' | 'mock'
/** queued -> running -> done (the model can be fetched) or error (see `error`). */
export type Scan3dStatus = 'queued' | 'running' | 'done' | 'error'

/**
 * POST /api/photo?op=3d-start. Signed like a photo upload, by the item's current owner (or its approved issuer until
 * the item first changes hands): base64 Ed25519 signature over the UTF-8 text scan3dMessage(item, hashes, ts) =
 * "TagiFi 3D v1\nitem:<item>\nimages:<sha256 hex of each decoded image, in order, joined by ','>\nts:<unix ms>".
 * ts within 5 minutes back / 1 minute ahead; each signature is accepted once. Body at most 4 MB.
 */
export interface Scan3dStartRequest {
  item: string
  /** 2..8 photos around the item (4..8 recommended): data:image/jpeg|webp|png;base64,..., each at most 600 KB decoded, all different. */
  images: string[]
  /** unix ms, signed */
  ts: number
  signer: string
  signature: string
}

export interface Scan3dStartResponse {
  /** TagiFi's id of this scan (32 hex chars); poll GET /api/photo?op=3d-status&scan=<scanId>. */
  scanId: string
  status: Scan3dStatus
}

/**
 * GET /api/photo?op=3d-status&scan=<scanId> (that scan) or &item=<item> (the item's current model: its newest finished
 * scan, else its newest scan). Public. 404 NO_SCAN when the item has none.
 */
export interface Scan3dStatusResponse {
  scanId: string
  item: string
  status: Scan3dStatus
  /** Of the GLB, once done. */
  sha256?: string
  bytes?: number
  points?: number
  /** unix ms */
  createdAt: number
  finishedAt?: number
  /** Once done: '/api/photo?op=3d-model&item=<item>&v=<sha256>' (or &scan=<scanId> for a scan that is not the item's current model). */
  modelPath?: string
  /** status 'error': why, in plain words. */
  error?: string
  /** How many photos the scan used. */
  images: number
  /** true for the simulator's mock service (a generated shape, not the item). */
  simulated: boolean
  /** ?item= only: a newer scan of the item that is not the one shown (still running, or failed). */
  latest?: { scanId: string; status: Scan3dStatus }
}

// ---- shared integration shapes (delivery, messaging, KYB, payouts) ----

/** A pickup or dropoff point. `phone` is E.164 (+2547XXXXXXXX); lat/lng help couriers in Nairobi (few zip codes). */
export interface Place {
  address: string
  name?: string
  phone?: string
  lat?: number
  lng?: number
  notes?: string
}

/** Delivery adapters: mock (simulated, Uber Direct-shaped), uber (Uber Direct), manual (the seller books e.g. Bolt Send). */
export type DeliveryKind = 'mock' | 'uber' | 'manual'
/** A provider's delivery status, normalised. at_door = the courier is at the buyer (Uber: dropoff + courier_imminent). */
export type DeliveryStatus = 'created' | 'courier_assigned' | 'picked_up' | 'at_door' | 'delivered' | 'cancelled' | 'returned' | 'failed'
export interface Courier {
  name?: string
  phone?: string
  vehicle?: string
  /** Manual deliveries: the service the seller booked (e.g. "Bolt Send"). */
  service?: string
}
export type MessagingKind = 'mock' | 'whatsapp' | 'africastalking'
export type KybKind = 'mock' | 'smileid' | 'dojah'
export type PayoutKind = 'mock' | 'daraja'

/** What a notification is about (one plain-text template each; none carries a dropoff PIN or a receipt before payment). */
export type NotifyEvent =
  | 'order_created'
  | 'order_armed'
  | 'courier_booked'
  | 'picked_up'
  | 'at_door'
  | 'paid'
  | 'completed'
  | 'delivered'
  | 'cancelled'
  | 'returned'
  | 'kyb_result'
  | 'biz_review'

/**
 * The summary of a business-registration check that is kept (no raw provider response, no director data). The mock
 * returns Smile ID's sandbox outcomes: CPR/0000/000000 verified (1012), ...001 not_found (1013), ...002 invalid (2413),
 * ...003 unavailable (1015).
 */
export interface KybResult {
  provider: KybKind
  status: 'verified' | 'not_found' | 'invalid' | 'unavailable' | 'error'
  /** The provider's result code, e.g. Smile ID's ResultCode. */
  code?: string
  legalName?: string
  registryStatus?: string
  registrationDate?: string
  /** Whether the registry's legal name matches the company name entered (case and punctuation ignored). */
  nameMatch?: boolean
  /** True for the mock: not a real registry check. */
  simulated: boolean
  jobRef: string
  checkedAt: number
}

/** A seller payout (M-Pesa B2C) for an order paid with M-Pesa. 'simulated' = the mock (no money moved). */
export interface PayoutRecord {
  orderId: string
  provider: PayoutKind
  status: 'simulated' | 'pending' | 'paid' | 'failed' | 'no_phone'
  amountKes: number
  /** 2547•••••123 */
  phoneMasked?: string
  ref?: string
  reason?: string
  at: number
}

// ---- accounts: /api/account (Authorization: Bearer <Privy access token>) ----

export type AccountRole = 'buyer' | 'seller' | 'business'

/**
 * Proof that the caller holds `wallet`: an Ed25519 signMessage over the UTF-8 text walletProofMessage(userId, wallet, ts)
 * = "TagiFi wallet link\nuser:<privy user id>\nwallet:<base58>\nts:<unix ms>", base64 signature, ts within 5 minutes.
 * Not needed when the wallet is linked to the Privy user in the identity token (header privy-id-token).
 */
export interface WalletProof {
  ts: number
  signature: string
}

/** The stored profile, keyed by the Privy user id. No email, no ID numbers. */
export interface Account {
  userId: string
  displayName: string
  /** E.164, +2547XXXXXXXX or +2541XXXXXXXX. */
  phone: string
  /**
   * WhatsApp chat with counterparts (default false). When true, the other side of this user's sales (a signed-in buyer
   * looking at their listed item, the buyer, seller or courier of their order) gets a wa.me link to this phone.
   */
  whatsappOptIn: boolean
  roles: AccountRole[]
  /** base58 Solana wallet. */
  wallet: string
  walletVerifiedBy: 'privy' | 'signature'
  consentAt: number
  createdAt: number
  updatedAt: number
}

export interface AccountRegisterRequest {
  displayName: string
  phone: string
  roles: AccountRole[]
  wallet: string
  walletProof?: WalletProof
  /** Consent to keep the profile and send order notifications (Kenya Data Protection Act). Must be true. */
  consent: true
  /** WhatsApp chat with counterparts (Account.whatsappOptIn). Omitted: keeps the current value (false for a new profile). */
  whatsappOptIn?: boolean
}

/** Partial update; a new wallet needs a proof like at registration. */
export interface AccountUpdateRequest {
  displayName?: string
  phone?: string
  whatsappOptIn?: boolean
  roles?: AccountRole[]
  wallet?: string
  walletProof?: WalletProof
}

export interface AccountResponse {
  userId: string
  account: Account | null
}

export interface SponsorResponse {
  wallet: string
  lamports: number
  signature: string
}

export interface InboxMessage {
  id: string
  at: number
  event: NotifyEvent
  text: string
  orderId?: string
}

export interface OutboxMessage extends InboxMessage {
  /** Masked: +2547•••••123 */
  to: string
  provider: MessagingKind
  status: 'simulated' | 'accepted' | 'failed'
}

/**
 * Admin requests carry a fresh signature by an admin wallet (Config.admin on chain, or HALISI_ADMIN_WALLETS) over
 * adminProofMessage(op, wallet, ts, target) = "TagiFi admin\nop:<op>\nwallet:<base58>\nts:<unix ms>" plus
 * "\ntarget:<target>" when the op has one (review: "<application id>:<decision>", payout: "<order id>"). Base64
 * signature, ts within 5 minutes, each signature usable once.
 */
export interface AdminProof {
  wallet: string
  ts: number
  signature: string
}

// ---- orders: /api/orders (marketplace, paid on handover) ----

/**
 * created (buyer ordered a listing) -> armed (the seller's Sell tap listed it with the delivery window, reserved for the
 * buyer; read from chain) -> courier_booked -> picked_up -> at_door -> paid (verified with M-Pesa, or on chain for
 * USDC) -> completed (ownership moved on chain) -> delivered. cancelled: before pickup. returned: the courier brought
 * it back unpaid.
 */
export type OrderState =
  | 'created'
  | 'armed'
  | 'courier_booked'
  | 'picked_up'
  | 'at_door'
  | 'paid'
  | 'completed'
  | 'delivered'
  | 'cancelled'
  | 'returned'

export type PaymentMethod = 'mpesa' | 'usdc'

export interface OrderDelivery {
  provider: DeliveryKind
  ref: string
  status: DeliveryStatus
  providerStatus: string
  trackingUrl?: string
  courier?: Courier
  feeKes?: number
  etaMin?: number
  updatedAt: number
}

export interface OrderPayment {
  method: PaymentMethod
  status: 'pending' | 'paid' | 'failed'
  receipt?: string
  reason?: string
  checkoutRequestId?: string
  /**
   * The on-chain proof of a wallet purchase: the TransferRecord PDA (base58) of the buy_with_usdc (or
   * complete_mpesa_sale) that paid this order, read from chain by the API.
   */
  record?: string
  at: number
}

export type OrderActor = 'buyer' | 'seller' | 'courier' | 'provider' | 'chain' | 'system'

export interface OrderView {
  id: string
  state: OrderState
  /** Who is asking: the buyer or the seller of this order. */
  role: 'buyer' | 'seller'
  item: string
  sale: string
  itemName: string
  seller: string
  buyer: string
  sellerName?: string
  buyerName?: string
  priceKes: number
  /** USDC base units (6 decimals), as a string. "0" = no USDC price. */
  priceUsdc: string
  dropoff: Place
  pickup?: Place
  delivery?: OrderDelivery
  payment?: OrderPayment
  payout?: PayoutRecord
  /** The armed delivery listing on chain: its created_ts, window and the last second it can be paid. */
  armed?: { createdTs: number; windowSecs: number; payBy: number }
  /** Seller only: the courier's link (shows only the status, and the dropoff PIN after payment). */
  courierUrl?: string
  /** Buyer only, once paid: the dropoff PIN to give the courier. */
  pin?: string
  /** What the courier does now: wait (unpaid), hand_over (PAID - hand over), done, return (cancelled / refused). */
  handover: 'wait' | 'hand_over' | 'done' | 'return'
  reason?: string
  createdAt: number
  updatedAt: number
  history: Array<{ from: OrderState | null; to: OrderState; at: number; by: OrderActor }>
}

export interface OrderCreateRequest {
  /** Item PDA of a listed item. */
  item: string
  /** Where to deliver. phone defaults to the buyer's account phone; name to the display name. */
  dropoff: Place
}

export interface OrderResponse {
  order: OrderView
}

export interface OrderListResponse {
  orders: OrderView[]
}

export interface OrderQuoteRequest {
  id: string
  provider?: DeliveryKind
  pickup: Place
}

export interface OrderQuoteResponse {
  provider: DeliveryKind
  feeKes: number
  quoteId?: string
  expiresAt: number
  etaMin?: number
}

export interface OrderBookRequest {
  id: string
  /** Default: the server's delivery provider (/api/health mode.delivery); 'manual' is always allowed. */
  provider?: DeliveryKind
  pickup: Place
  quoteId?: string
  /** provider 'manual': the courier the seller booked (e.g. service "Bolt Send", rider name and phone). */
  courier?: Courier & { trackingUrl?: string }
}

/**
 * POST /api/orders?op=paid: "I paid, check it". Never trusted as such: 'usdc' (the default) is checked on chain (the
 * item is the buyer's and its newest TransferRecord is a buy_with_usdc from the order's seller to its buyer, at the
 * order's USDC price, after the delivery listing was armed), else 409 NOT_PAID; 'mpesa' with the M-Pesa status
 * (503 MPESA_DISABLED while M-Pesa is off). The order also turns paid by itself on the next read once the chain shows it.
 */
export interface OrderPaidRequest {
  id: string
  method?: PaymentMethod
  /** method 'mpesa': the checkout from POST /api/mpesa?op=stk (it is attached to the order automatically too). */
  checkoutRequestId?: string
}

export interface OrderCourierStatusRequest {
  /** Seller (Privy) requests name the order; a courier (X-Courier-Token header) does not. */
  id?: string
  status: 'picked_up' | 'at_door' | 'delivered' | 'returned'
}

/** The seller (Privy) gets the order back; the courier (X-Courier-Token) gets their view. */
export interface OrderCourierStatusResponse {
  order?: OrderView
  courier?: CourierView
}

/** GET /api/orders?op=courier with header X-Courier-Token: what the courier may see, nothing more. */
export interface CourierView {
  state: OrderState
  label: 'Waiting for payment' | 'PAID - hand over' | 'Delivered' | 'Cancelled' | 'Returned'
  paid: boolean
  itemName: string
  /** The dropoff PIN, only once paid. */
  pin?: string
  delivery?: { provider: DeliveryKind; status: DeliveryStatus }
  updatedAt: number
}

// ---- business onboarding: /api/biz ----

export type BizStatus = 'pending_review' | 'approved' | 'rejected'

export interface BizContact {
  name: string
  email?: string
  /** E.164 Kenyan number. */
  phone: string
}

export interface BizApplyRequest {
  companyName: string
  /** Kenyan BRS formats: PVT-XXXXXXX, CPR/YYYY/NNNNNN, BN-XXXXXX or BN/YYYY/NNNNNN, LLP-XXXXXX. */
  registrationNumber: string
  /** Company KRA PIN, /^[A-Z][0-9]{9}[A-Z]$/. Optional. */
  kraPin?: string
  /** Smile ID needs both for Kenya (sandbox: 00000 / 0000). */
  postalCode?: string
  postalAddress?: string
  contact: BizContact
  /** The wallet that will be the on-chain issuer: the account wallet, or proven with walletProof. */
  issuerWallet: string
  walletProof?: WalletProof
  consent: true
}

export interface BizApplication {
  id: string
  companyName: string
  registrationNumber: string
  registrationType: 'PVT' | 'CPR' | 'BN' | 'LLP' | 'C'
  kraPin?: string
  contact: BizContact
  issuerWallet: string
  status: BizStatus
  kyb: KybResult
  review?: { decision: 'approve' | 'reject'; note?: string; by: string; at: number }
  consentAt: number
  createdAt: number
  updatedAt: number
}

export interface BizStatusResponse {
  application: BizApplication | null
}

export interface BizListResponse {
  applications: BizApplication[]
}

export interface BizReviewRequest {
  /** signAdminProof(.., 'biz-review', `${id}:${decision}:${updatedAt}`) */
  admin: AdminProof
  id: string
  decision: 'approve' | 'reject'
  /** BizApplication.updatedAt of the version the admin reviewed; 409 BIZ_CHANGED when the stored one differs. */
  updatedAt: number
  note?: string
}

/** Public: an approved business behind an issuer wallet (for a "KYB verified" badge). */
export interface BizPublicResponse {
  business: { companyName: string; issuerWallet: string; approvedAt: number } | null
}

// ---- payouts: /api/mpesa?op=payout (admin) ----

export interface PayoutApiRequest {
  admin: AdminProof
  orderId: string
}

export interface PayoutResponse {
  payout: PayoutRecord
}

// ---- every endpoint ----

/** Body of a successful JSON response. */
export type Ok<T> = { ok: true } & T

/** Request and response body of every JSON endpoint, keyed by "METHOD /path" (under /api). */
/**
 * Request and response body of every JSON endpoint, keyed by "METHOD /path" (under /api). Each area is one serverless
 * function that dispatches on ?op= (Vercel Hobby allows 12 functions). The old paths still work as aliases (vercel.json
 * rewrites and server/dev.ts): /sim/chips, /sim/tap, /static/sign, /mpesa/stk, /mpesa/status, /mpesa/callback.
 *
 * auth: 'privy' = header Authorization: Bearer <Privy access token> (optionally privy-id-token: <identity token>);
 * 'courier' = header X-Courier-Token: <token from the seller's courierUrl>; 'admin' = an AdminProof in the body.
 */
export interface Endpoints {
  'GET /health': { res: HealthResponse }
  'POST /tap': { req: TapRequest; res: TapResponse }
  'GET /sim?op=chips': { res: { chips: SimChip[] } }
  'POST /sim?op=chips': { req: { label?: string }; res: SimChip }
  'POST /sim?op=tap': { req: { uid: string }; res: SimTapResponse }
  'POST /sim?op=static-sign': { req: { uid: string }; res: StaticSignResponse }
  'POST /sim?op=qr': { req: SimQrRequest; res: SimQrResponse }
  /** counter: the decimal counter of the QR on screen (SimQrResponse.counter). */
  'GET /sim?op=qr-status': { query: { uid: string; counter: string }; res: SimQrStatusResponse }
  /** Every M-Pesa operation answers 503 MPESA_DISABLED unless PAYMENTS_MPESA=1 (/api/health mode.mpesa 'off'). */
  'POST /mpesa?op=stk': { req: StkRequest; res: StkResponse }
  'GET /mpesa?op=status': { query: { id: string }; res: MpesaStatusResponse }
  'POST /mpesa?op=payout': { req: PayoutApiRequest; res: PayoutResponse; auth: 'admin' }
  'POST /photo': { req: PhotoUploadRequest; res: PhotoUploadResponse }
  'POST /photo?op=3d-start': { req: Scan3dStartRequest; res: Scan3dStartResponse }
  /** v: ignored by the server (a cache buster for the 30 s cache of finished answers). */
  'GET /photo?op=3d-status': { query: { item?: string; scan?: string; v?: string }; res: Scan3dStatusResponse }
  // GET /photo?op=3d-model&item=<item>[&v=<sha256>] (or &scan=<scanId>): the GLB bytes (model/gltf-binary), not JSON.

  'GET /account?op=me': { res: AccountResponse; auth: 'privy' }
  'POST /account?op=register': { req: AccountRegisterRequest; res: AccountResponse; auth: 'privy' }
  'POST /account?op=update': { req: AccountUpdateRequest; res: AccountResponse; auth: 'privy' }
  'POST /account?op=delete': { req: Record<string, never>; res: AccountResponse; auth: 'privy' }
  'POST /account?op=sponsor': { req: Record<string, never>; res: SponsorResponse; auth: 'privy' }
  'GET /account?op=inbox': { res: { messages: InboxMessage[] }; auth: 'privy' }
  'POST /account?op=outbox': { req: { admin?: AdminProof }; res: { messages: OutboxMessage[] }; auth: 'admin' }
  /**
   * WhatsApp link to the seller of a listed item, for a signed-in user with a TagiFi profile (NO_ACCOUNT otherwise):
   * available only when the seller turned on whatsappOptIn. 404 UNKNOWN_ITEM / NO_SALE (public chain facts), 409
   * OWN_ITEM for the seller. Rate limit: 60 per 10 minutes per IP and per user.
   */
  'GET /account?op=contact': { query: { item: string }; res: ContactResponse; auth: 'privy' }

  'POST /orders?op=create': { req: OrderCreateRequest; res: OrderResponse; auth: 'privy' }
  'GET /orders?op=get': { query: { id: string }; res: OrderResponse; auth: 'privy' }
  'GET /orders?op=list': { query: { as?: 'buyer' | 'seller' }; res: OrderListResponse; auth: 'privy' }
  'POST /orders?op=arm': { req: { id: string }; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=quote': { req: OrderQuoteRequest; res: OrderQuoteResponse; auth: 'privy' }
  'POST /orders?op=book': { req: OrderBookRequest; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=cancel': { req: { id: string; reason?: string }; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=paid': { req: OrderPaidRequest; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=complete': { req: { id: string }; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=returned': { req: { id: string }; res: OrderResponse; auth: 'privy' }
  'POST /orders?op=courier-status': { req: OrderCourierStatusRequest; res: OrderCourierStatusResponse; auth: 'privy' | 'courier' }
  'POST /orders?op=advance': { req: { id: string }; res: OrderResponse; auth: 'privy' }
  'GET /orders?op=courier': { res: CourierView; auth: 'courier' }
  /**
   * WhatsApp link to the other side of an order: the buyer gets the seller, the seller gets the buyer, the courier
   * (X-Courier-Token, no id) the buyer or, with with=seller, the seller. Only parties of the order (403 NOT_PARTY /
   * BAD_COURIER_TOKEN); available only when that person turned on whatsappOptIn, never for a cancelled order. Rate
   * limit: 60 per 10 minutes per IP.
   */
  'GET /orders?op=contact': { query: { id?: string; with?: 'buyer' | 'seller' }; res: ContactResponse; auth: 'privy' | 'courier' }
  'POST /orders?op=handover': { req: { pin?: string }; res: CourierView; auth: 'courier' }

  'POST /biz?op=apply': { req: BizApplyRequest; res: BizStatusResponse; auth: 'privy' }
  'GET /biz?op=status': { res: BizStatusResponse; auth: 'privy' }
  'GET /biz?op=public': { query: { wallet: string }; res: BizPublicResponse }
  'POST /biz?op=list': { req: { admin: AdminProof }; res: BizListResponse; auth: 'admin' }
  'POST /biz?op=review': { req: BizReviewRequest; res: BizStatusResponse; auth: 'admin' }
}

/**
 * Webhooks (providers call these; not for the app): POST /api/orders?op=webhook&src=uber|mock (x-uber-signature /
 * x-mock-signature: hex HMAC-SHA256 of the raw body), GET|POST /api/account?op=whatsapp-webhook (hub.verify_token
 * handshake; X-Hub-Signature-256), POST /api/mpesa?op=callback&s=<MPESA_CALLBACK_SECRET> (Daraja STK),
 * POST /api/mpesa?op=payout-result&s=<MPESA_CALLBACK_SECRET> (Daraja B2C result).
 */

/** Every `code` the API sends in an error body. The app maps some of them to its own text (lib/errors.ts API_TEXT). */
export type ApiErrorCode =
  // request shape and HTTP guard (any endpoint)
  | 'METHOD'
  | 'BAD_ORIGIN'
  | 'BAD_CONTENT_TYPE'
  | 'BAD_JSON'
  | 'TOO_LARGE'
  | 'FIELD_TOO_LONG'
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'INTERNAL'
  // server configuration
  | 'MISCONFIGURED'
  /** 503: the database is down or busy just now (try again in a moment) */
  | 'DB_UNAVAILABLE'
  | 'STORE_REQUIRED'
  | 'NO_KEY'
  | 'BAD_KEY'
  // chain access
  | 'RPC_UNAVAILABLE'
  | 'RPC_ERROR'
  // taps and chips
  | 'BAD_URL'
  | 'BAD_ACTION'
  | 'BAD_PUBKEY'
  | 'BAD_HEX'
  | 'BAD_PICC'
  | 'BAD_CMAC'
  | 'BAD_UID'
  | 'BAD_SIG'
  | 'NO_CHIP_DATA'
  | 'NO_ACTOR'
  | 'ITEM_MISMATCH'
  | 'ITEM_EXISTS'
  | 'UNKNOWN_ITEM'
  | 'ITEM_STOLEN'
  | 'NOT_OWNER'
  | 'REPLAY'
  | 'STALE_COUNTER'
  | 'HANDOFF_EXPIRED'
  | 'COUNTER_EXHAUSTED'
  // simulator
  | 'SIM_DISABLED'
  | 'NOT_VIRTUAL'
  | 'NO_UID'
  | 'STICKER_REGISTERED'
  // tap-to-pay window
  | 'NO_SALE'
  | 'SALE_EXPIRED'
  | 'NO_KES_PRICE'
  | 'NO_USDC_PRICE'
  | 'PRICE_MISMATCH'
  | 'NOT_RESERVED_BUYER'
  // M-Pesa
  | 'BAD_AMOUNT'
  | 'BAD_PHONE'
  | 'NEED_TAP'
  | 'BAD_TAP'
  | 'TAP_EXPIRED'
  | 'MPESA_DISABLED'
  | 'MPESA_AUTH'
  | 'MPESA_STK'
  | 'MPESA_UNAVAILABLE'
  | 'BAD_ID'
  | 'NO_ID'
  | 'BAD_CALLBACK'
  | 'FORBIDDEN'
  // photos
  | 'BAD_ITEM'
  | 'NO_ITEM'
  | 'NO_PHOTO'
  | 'BAD_IMAGE'
  | 'IMAGE_TOO_LARGE'
  | 'BAD_SIGNER'
  | 'BAD_SIGNATURE'
  | 'BAD_TS'
  | 'STALE_TS'
  | 'NOT_ALLOWED'
  | 'PHOTO_NEWER'
  // 3D scans
  | 'BAD_IMAGE_COUNT'
  | 'BAD_SCAN'
  | 'NO_SCAN'
  | 'SCAN3D_DISABLED'
  | 'SCAN3D_UNAVAILABLE'
  | 'SCAN3D_ERROR'
  | 'SCAN3D_IN_PROGRESS'
  | 'SCAN3D_NOT_READY'
  | 'SCAN3D_FAILED'
  | 'SCAN3D_INTEGRITY'
  | 'MODEL_TOO_LARGE'
  // op-dispatched endpoints
  | 'UNKNOWN_OP'
  // accounts (Privy)
  | 'AUTH_DISABLED'
  | 'AUTH_REQUIRED'
  | 'BAD_TOKEN'
  | 'NO_ACCOUNT'
  | 'BAD_NAME'
  | 'BAD_ROLES'
  | 'CONSENT_REQUIRED'
  | 'BAD_WALLET_PROOF'
  | 'WALLET_TAKEN'
  | 'NOT_ADMIN'
  | 'BAD_ADMIN_PROOF'
  // devnet SOL sponsor
  | 'SPONSOR_DISABLED'
  | 'SPONSOR_MAINNET'
  | 'SPONSOR_USED'
  | 'SPONSOR_NOT_NEEDED'
  | 'SPONSOR_FAILED'
  // orders
  | 'NO_ORDER'
  | 'NOT_PARTY'
  | 'OWN_ITEM'
  | 'ORDER_ACTIVE'
  | 'ORDER_STATE'
  | 'NOT_ARMED'
  | 'PRICE_CHANGED'
  | 'NOT_PAID'
  | 'NOT_TRANSFERRED'
  | 'PAYMENT_MISMATCH'
  | 'BAD_PLACE'
  | 'BAD_PIN'
  | 'BAD_COURIER_TOKEN'
  // integrations
  | 'DELIVERY_DISABLED'
  | 'DELIVERY_ERROR'
  | 'WEBHOOK_SIGNATURE'
  | 'KYB_DISABLED'
  | 'KYB_ERROR'
  | 'PAYOUT_DISABLED'
  | 'PAYOUT_ERROR'
  // business onboarding
  | 'BAD_REGISTRATION'
  | 'BAD_KRA_PIN'
  | 'BAD_EMAIL'
  | 'NO_APPLICATION'
  | 'BIZ_APPROVED'
  | 'BIZ_CHANGED'

/** Body of every error response. */
export interface ApiErrorBody {
  ok: false
  code: ApiErrorCode
  error: string
}
