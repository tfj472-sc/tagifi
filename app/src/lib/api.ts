import type {
  Account,
  AccountRegisterRequest,
  AccountUpdateRequest,
  AdminProof,
  Attestation as ContractAttestation,
  BizApplication,
  BizApplyRequest,
  BizReviewRequest,
  ContactResponse,
  CourierView,
  Endpoints,
  HealthResponse,
  MpesaStatusResponse,
  OrderBookRequest,
  OrderCourierStatusRequest,
  OrderCreateRequest,
  OrderPaidRequest,
  OrderQuoteRequest,
  OrderView,
  Scan3dStartRequest,
  Scan3dStatusResponse,
  SimChip,
  SimQrResponse,
  SimQrStatusResponse,
  TapAction as ContractTapAction,
  TapResponse,
} from '../../shared/api-contract'
import { ApiError } from './errors'

// Request and response types come from the shared contract (app/shared/api-contract.ts), which the API's handlers
// satisfy too; these names are what the rest of the app imports.
export type Attestation = ContractAttestation
export type TapAction = ContractTapAction
export type TapResult = TapResponse & {
  at: number // client timestamp (ms) when the tap was verified
}
export type VirtualChip = SimChip
export type Health = HealthResponse
export type MpesaStatus = MpesaStatusResponse
export type Scan3dView = Scan3dStatusResponse
export type { Account, BizApplication, ContactResponse, CourierView, OrderView, SimQrResponse, SimQrStatusResponse }

type PathOf<K, M extends string> = K extends `${M} ${infer P}` ? P : never
type GetPath = PathOf<keyof Endpoints, 'GET'>
type PostPath = PathOf<keyof Endpoints, 'POST'>
type Endpoint<K> = K extends keyof Endpoints ? Endpoints[K] : never
type ResOf<K> = Endpoint<K> extends { res: infer R } ? R : never
type ReqOf<K> = Endpoint<K> extends { req: infer R } ? R : never
type QueryOf<K> = Endpoint<K> extends { query: infer Q } ? Q : undefined

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, init)
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the TagiFi API. Is the server running?')
  }
  let body: { ok?: boolean; code?: string; error?: string } & Record<string, unknown>
  try {
    body = (await res.json()) as typeof body
  } catch {
    throw new ApiError('BAD_RESPONSE', `Unexpected API response (${res.status})`)
  }
  if (!res.ok || body.ok === false) throw new ApiError(body.code ?? 'ERROR', body.error ?? `API error ${res.status}`)
  return body as T
}

const withQuery = (path: string, q: Record<string, string | undefined> | undefined): string => {
  const entries = Object.entries(q ?? {}).filter((e): e is [string, string] => e[1] !== undefined)
  if (!entries.length) return path
  return `${path}${path.includes('?') ? '&' : '?'}${entries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`
}

/** GET /api<path>, typed by the contract. Query values are URI-encoded; keys are the contract's fixed names. */
const get = <P extends GetPath>(path: P, ...query: QueryOf<`GET ${P}`> extends undefined ? [] : [QueryOf<`GET ${P}`>]) =>
  call<ResOf<`GET ${P}`>>(withQuery(path, query[0] as Record<string, string> | undefined))

/** POST /api<path> with a JSON body, typed by the contract. */
const post = <P extends PostPath>(path: P, body: ReqOf<`POST ${P}`>) =>
  call<ResOf<`POST ${P}`>>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

// ---- signed-in calls (Privy) ----

/**
 * Where signed-in calls get the Privy tokens. The Privy provider sets it once (usePrivy().getAccessToken and,
 * optionally, useIdentityToken's token, whose linked wallets prove the wallet without a signature).
 */
export interface AuthTokens {
  accessToken: string | null
  identityToken?: string | null
}
let tokenSource: (() => Promise<AuthTokens>) | null = null
export function setAuthTokenSource(src: (() => Promise<AuthTokens>) | null): void {
  tokenSource = src
}

async function authHeaders(): Promise<Record<string, string>> {
  const t = tokenSource ? await tokenSource() : null
  if (!t?.accessToken) throw new ApiError('AUTH_REQUIRED', 'Log in first')
  return { Authorization: `Bearer ${t.accessToken}`, ...(t.identityToken ? { 'privy-id-token': t.identityToken } : {}) }
}

const authGet = async <P extends GetPath>(path: P, ...query: QueryOf<`GET ${P}`> extends undefined ? [] : [QueryOf<`GET ${P}`>]) =>
  call<ResOf<`GET ${P}`>>(withQuery(path, query[0] as Record<string, string> | undefined), { headers: await authHeaders() })

const authPost = async <P extends PostPath>(path: P, body: ReqOf<`POST ${P}`>) =>
  call<ResOf<`POST ${P}`>>(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify(body) })

/** Courier calls carry the token of the courier link (#/courier?t=...) in a header, never in the API URL. */
const courierHeaders = (token: string) => ({ 'X-Courier-Token': token })

// ---- signed messages (the exact texts the API checks, app/api/_lib/auth.ts) ----

/** Text a wallet signs (signMessage, UTF-8) to link itself to the Privy user. Base64 the 64-byte signature. */
export const walletProofMessage = (userId: string, wallet: string, ts: number): string => `TagiFi wallet link\nuser:${userId}\nwallet:${wallet}\nts:${ts}`

/**
 * Text an admin wallet signs for one admin request. op/target per request: biz list 'biz-list'; biz review
 * 'biz-review' with target '<application id>:<approve|reject>:<updatedAt>' (bizReviewTarget); outbox 'outbox'; payout 'payout' with target
 * '<order id>'. Each signature is accepted once, within 5 minutes.
 */
/** The target of a 'biz-review' proof: the application, the decision and the version reviewed (its updatedAt). */
export const bizReviewTarget = (id: string, decision: 'approve' | 'reject', updatedAt: number): string => `${id}:${decision}:${updatedAt}`

export const adminProofMessage = (op: string, wallet: string, ts: number, target?: string): string =>
  `TagiFi admin\nop:${op}\nwallet:${wallet}\nts:${ts}${target ? `\ntarget:${target}` : ''}`

/** Sign one admin request with a wallet's signMessage. */
export async function signAdminProof(
  signMessage: (m: Uint8Array) => Promise<Uint8Array>,
  wallet: string,
  op: string,
  target?: string,
): Promise<AdminProof> {
  const ts = Date.now()
  const sig = await signMessage(new TextEncoder().encode(adminProofMessage(op, wallet, ts, target)))
  return { wallet, ts, signature: bytesToBase64(sig) }
}

/** Sign the wallet link for `userId` with a wallet's signMessage. */
export async function signWalletProof(signMessage: (m: Uint8Array) => Promise<Uint8Array>, userId: string, wallet: string) {
  const ts = Date.now()
  const sig = await signMessage(new TextEncoder().encode(walletProofMessage(userId, wallet, ts)))
  return { ts, signature: bytesToBase64(sig) }
}

function bytesToBase64(b: Uint8Array): string {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s)
}

// ---- taps, simulator, M-Pesa ----

export interface TapParams {
  /** chip URL query string (picc+cmac or uid+sig) or full URL */
  url: string
  action: TapAction
  actor?: string
  item?: string
}
export async function apiTap(p: TapParams): Promise<TapResult> {
  const r = await post('/tap', { url: p.url, action: p.action, actor: p.actor, item: p.item })
  return { ...r, at: Date.now() }
}
export const apiHealth = () => get('/health')
export const apiSimList = async () => (await get('/sim?op=chips')).chips
export const apiSimMint = (label: string) => post('/sim?op=chips', { label })
export const apiSimTap = (uid: string) => post('/sim?op=tap', { uid })
export const apiStaticSign = (uid: string) => post('/sim?op=static-sign', { uid })
/**
 * The next tap URL of a virtual chip, to show as a QR code (encode `url`). Ask again after `refreshMs`, or at once
 * when apiSimQrStatus says `consumed` (the buyer scanned it). `item`: the item the chip must belong to.
 */
export const apiSimQr = (uid: string, item?: string) => post('/sim?op=qr', item ? { uid, item } : { uid })
/** Whether the QR on screen (its uid and counter) was scanned: poll every `statusPollMs` while it is shown. */
export const apiSimQrStatus = (uid: string, counter: number) => get('/sim?op=qr-status', { uid, counter: String(counter) })
/**
 * M-Pesa (only when /api/health mode.mpesa is not 'off'; otherwise every call fails with MPESA_DISABLED and payments
 * are wallet to wallet in USDC). tap: the buyer's fresh Buy tap attestation for this item (the server only sends
 * prompts for a tapped item).
 */
export const apiMpesaStk = (b: { sale: string; buyer: string; phone: string; amountKes: number; tap: Attestation }) => post('/mpesa?op=stk', b)
export const apiMpesaStatus = (id: string) => get('/mpesa?op=status', { id })
/** Admin: pay the seller of a completed M-Pesa order (PAYOUT_PROVIDER on). Proof: signAdminProof(.., 'payout', orderId). */
export const apiPayout = (orderId: string, admin: AdminProof) => post('/mpesa?op=payout', { orderId, admin })

// ---- accounts ----

export const apiAccountMe = () => authGet('/account?op=me')
export const apiAccountRegister = (b: AccountRegisterRequest) => authPost('/account?op=register', b)
export const apiAccountUpdate = (b: AccountUpdateRequest) => authPost('/account?op=update', b)
export const apiAccountDelete = () => authPost('/account?op=delete', {})
/** Devnet SOL for the account's new wallet (once; mode.sponsor in /api/health says whether it is offered). */
export const apiSponsor = () => authPost('/account?op=sponsor', {})
export const apiInbox = async () => (await authGet('/account?op=inbox')).messages
/** Every message sent (masked phones). Admin proof: signAdminProof(.., 'outbox'); not needed on a local simulator. */
export const apiOutbox = async (admin?: AdminProof) => (await post('/account?op=outbox', { admin })).messages
/**
 * WhatsApp chat with the seller of a listed item (signed in, with a profile). `available: false` when the seller has
 * not turned on WhatsApp chat; otherwise open `url` (wa.me, message prefilled). Turn your own on with
 * apiAccountUpdate({ whatsappOptIn: true }).
 */
export const apiSellerContact = (item: string): Promise<ContactResponse> => authGet('/account?op=contact', { item })

// ---- orders (marketplace, paid on handover) ----

export const apiOrderCreate = async (b: OrderCreateRequest) => (await authPost('/orders?op=create', b)).order
export const apiOrderGet = async (id: string) => (await authGet('/orders?op=get', { id })).order
export const apiOrderList = async (as?: 'buyer' | 'seller') => (await authGet('/orders?op=list', as ? { as } : {})).orders
/** Seller, after the Sell tap + list_for_sale with DELIVERY_WINDOW_SECS reserved for order.buyer. */
export const apiOrderArm = async (id: string) => (await authPost('/orders?op=arm', { id })).order
export const apiOrderQuote = (b: OrderQuoteRequest) => authPost('/orders?op=quote', b)
export const apiOrderBook = async (b: OrderBookRequest) => (await authPost('/orders?op=book', b)).order
export const apiOrderCancel = async (id: string, reason?: string) => (await authPost('/orders?op=cancel', { id, reason })).order
/** "I paid": checked on chain (method 'usdc', the default: the buy_with_usdc purchase), never taken on trust (NOT_PAID). */
export const apiOrderPaid = async (b: OrderPaidRequest) => (await authPost('/orders?op=paid', b)).order
/** WhatsApp chat with the other side of an order (the buyer gets the seller, the seller the buyer), when they opted in. */
export const apiOrderContact = (id: string): Promise<ContactResponse> => authGet('/orders?op=contact', { id })
/** After complete_mpesa_sale (or buy_with_usdc): the server checks the owner on chain. */
export const apiOrderComplete = async (id: string) => (await authPost('/orders?op=complete', { id })).order
export const apiOrderReturned = async (id: string) => (await authPost('/orders?op=returned', { id })).order
/** Seller: hand-set status of a manual (or simulated) courier. */
export const apiOrderCourierStatus = async (b: OrderCourierStatusRequest & { id: string }) => (await authPost('/orders?op=courier-status', b)).order
/** Simulator: the simulated courier's next step now. */
export const apiOrderAdvance = async (id: string) => (await authPost('/orders?op=advance', { id })).order

// ---- the courier's link ----

export const apiCourierView = (token: string) => call<CourierView & { ok: true }>('/orders?op=courier', { headers: courierHeaders(token) })
export const apiCourierHandover = (token: string, pin?: string) =>
  call<CourierView & { ok: true }>('/orders?op=handover', { method: 'POST', headers: { 'Content-Type': 'application/json', ...courierHeaders(token) }, body: JSON.stringify({ pin }) })
/** The courier's WhatsApp link to the buyer (default) or the seller of the order, when that person opted in. */
export const apiCourierContact = (token: string, withWho: 'buyer' | 'seller' = 'buyer') =>
  call<ContactResponse & { ok: true }>(`/orders?op=contact&with=${withWho}`, { headers: courierHeaders(token) })
export const apiCourierSetStatus = async (token: string, status: OrderCourierStatusRequest['status']) =>
  (await call<{ ok: true; courier?: CourierView }>('/orders?op=courier-status', { method: 'POST', headers: { 'Content-Type': 'application/json', ...courierHeaders(token) }, body: JSON.stringify({ status }) })).courier

// ---- business onboarding ----

export const apiBizApply = async (b: BizApplyRequest) => (await authPost('/biz?op=apply', b)).application
export const apiBizStatus = async () => (await authGet('/biz?op=status')).application
export const apiBizPublic = async (wallet: string) => (await get('/biz?op=public', { wallet })).business
/** Admin: proof from signAdminProof(.., 'biz-list'). */
export const apiBizList = async (admin: AdminProof) => (await post('/biz?op=list', { admin })).applications
/** Admin: proof from signAdminProof(.., 'biz-review', bizReviewTarget(id, decision, updatedAt)), updatedAt the version reviewed. */
export const apiBizReview = async (b: BizReviewRequest) => (await post('/biz?op=review', b)).application

// ---- 3D scans (served by /api/photo; sign the request with lib/scan3d.ts signScan3d) ----

/** Start a 3D scan from 2..8 signed photos. Poll get3dStatus({ scan: scanId }) every few seconds until done or error. */
export const start3dScan = (b: Scan3dStartRequest) => post('/photo?op=3d-start', b)
/**
 * A scan's status ({ scan }), or an item's current 3D model ({ item }: its newest finished scan, else its newest scan;
 * ApiError NO_SCAN when it has none). Finished answers are cached for 30 s: pass `bust` (e.g. the scan id just
 * finished) to skip that cache.
 */
export const get3dStatus = (q: { scan: string } | { item: string; bust?: string }) =>
  get('/photo?op=3d-status', 'scan' in q ? { scan: q.scan } : { item: q.item, v: q.bust })
/** The item's current 3D model, or null when it has none. */
export async function find3dModel(item: string, bust?: string): Promise<Scan3dView | null> {
  try {
    return await get3dStatus({ item, bust })
  } catch (err) {
    if (err instanceof ApiError && err.code === 'NO_SCAN') return null
    throw err
  }
}
/**
 * URL of an item's 3D model (GLB, model/gltf-binary) on TagiFi's own API. Prefer a status's `modelPath` (versioned
 * by the model's sha256 and cached for a day); without `version` the URL is cached for 5 minutes.
 */
export function model3dUrl(item: string, version?: string): string {
  const base = `/api/photo?op=3d-model&item=${encodeURIComponent(item)}`
  return version ? `${base}&v=${encodeURIComponent(version)}` : base
}
