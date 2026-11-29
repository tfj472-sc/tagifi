import { randomBytes } from 'node:crypto'
import type { SimChip, SimQrResponse, SimQrStatusResponse, SimTapResponse, StaticSignResponse } from '../../shared/api-contract.js'
import { appUrl, simEnabled, sunKeys } from './config.js'
import { counterKeys, getStore } from './store.js'
import { buildSunParams, chipKeys, MAX_SUN_COUNTER } from './sun.js'
import { pubkeyBytes } from './attestation.js'
import { fetchItem, itemPda } from './chain.js'
import { staticSig } from './chips/static-sticker.js'
import { VIRTUAL_UID_PREFIX } from './chips/virtual.js'
import { ApiError, bytesToHex, chipHashOf, hexToBytes, staticChipHashOf } from './util.js'

export type VirtualChip = SimChip

const LIST_KEY = 'sim:chips'

export function requireSim(): void {
  if (!simEnabled()) throw new ApiError(403, 'SIM_DISABLED', 'Simulator is disabled (HALISI_ENABLE_SIM=0)')
}

export async function listChips(): Promise<VirtualChip[]> {
  return (await getStore().get<VirtualChip[]>(LIST_KEY)) ?? []
}

export async function mintChip(label?: string): Promise<VirtualChip> {
  requireSim()
  const uid = Buffer.concat([Buffer.from([VIRTUAL_UID_PREFIX]), randomBytes(6)])
  const store = getStore()
  const chips = await listChips()
  const chip: VirtualChip = {
    uid: bytesToHex(uid),
    label: (label ?? '').trim().slice(0, 40) || `Virtual chip ${chips.length + 1}`,
    chipHash: bytesToHex(chipHashOf(uid)),
    virtual: true,
    createdAt: Date.now(),
  }
  await store.set(LIST_KEY, [...chips, chip].slice(-200))
  await store.set(`sim:ctr:${chip.uid}`, 0)
  return chip
}

/** Next valid SUN URL for a virtual chip (increments its read counter, exactly as a real chip would). */
export async function nextTap(uidHex: string): Promise<SimTapResponse> {
  requireSim()
  const uid = hexToBytes(uidHex, 7)
  if (uid[0] !== VIRTUAL_UID_PREFIX) throw new ApiError(400, 'NOT_VIRTUAL', 'Not a virtual chip UID')
  const store = getStore()
  const key = `sim:ctr:${bytesToHex(uid)}`
  // Continue above every counter seen for this chip, so a lost/other-instance store (serverless without
  // Upstash) or a restarted dev server never makes a virtual chip repeat or fall behind the chain.
  const ck = counterKeys(chipHashOf(uid))
  const [known, act, chk, chain] = await Promise.all([
    store.get<number>(key),
    store.get<number>(ck.act),
    store.get<number>(ck.chk),
    fetchItem(chipHashOf(uid)).catch(() => null),
  ])
  const counter = Math.max(known ?? 0, act ?? 0, chk ?? 0, chain?.lastCounter ?? 0) + 1
  if (counter > MAX_SUN_COUNTER) throw new ApiError(409, 'COUNTER_EXHAUSTED', 'Chip read counter exhausted')
  await store.set(key, counter)
  // a virtual chip carries its own diversified key, exactly like a personalised real chip
  const { picc, cmac } = buildSunParams(chipKeys(sunKeys(), uid), uid, counter)
  return { url: `${appUrl()}/t?picc=${picc}&cmac=${cmac}`, picc, cmac, counter, uid: bytesToHex(uid) }
}

// ---- the virtual chip as a QR code (demos without NFC stickers) ----

/** The seller's screen asks for a new QR this often (sooner right after a scan: see qrStatus). */
export const QR_REFRESH_MS = 20_000
/** And polls qrStatus this often while a QR is shown. */
export const QR_STATUS_POLL_MS = 2_500

const simCounterKey = (uid: Uint8Array) => `sim:ctr:${bytesToHex(uid)}`

function virtualUid(uidHex: string): Buffer {
  const uid = hexToBytes(uidHex, 7)
  if (uid[0] !== VIRTUAL_UID_PREFIX) throw new ApiError(400, 'NOT_VIRTUAL', 'Not a virtual chip UID')
  return uid
}

/**
 * POST /api/sim?op=qr: the next tap URL of a virtual chip, shown as a QR code on the seller's screen. The buyer scans
 * it with the phone camera and the app opens the tap page exactly as for a real chip (same SUN URL, same checks). Same
 * rules as nextTap (simulator on, any virtual chip); `item`, when given, must be the chip's item. Each call issues a
 * new counter, so an earlier QR that nobody scanned still works until a later tap of the chip is used (like a chip's
 * URL until its next tap; a virtual chip proves nothing about a physical item).
 */
export async function qrTap(uidHex: string, item?: string): Promise<SimQrResponse> {
  requireSim()
  const uid = virtualUid(uidHex)
  if (item !== undefined) {
    pubkeyBytes(item, 'item')
    if (itemPda(chipHashOf(uid)).toBase58() !== item) throw new ApiError(400, 'ITEM_MISMATCH', 'This chip does not belong to the given item')
  }
  const t = await nextTap(bytesToHex(uid))
  return { ...t, issuedAt: Date.now(), refreshMs: QR_REFRESH_MS, statusPollMs: QR_STATUS_POLL_MS }
}

/**
 * GET /api/sim?op=qr-status: whether the QR (uid, counter) was used. `consumed` is exactly "a check with this URL
 * would now be refused": the counter is at or below the last counter a Check or an action claimed (the store's replay
 * keys, which every tap claims before the API signs anything, so the chain never runs ahead of them).
 */
export async function qrStatus(uidHex: string, counterArg: unknown): Promise<SimQrStatusResponse> {
  requireSim()
  const uid = virtualUid(uidHex)
  const counter = typeof counterArg === 'string' && /^\d{1,8}$/.test(counterArg) ? Number(counterArg) : typeof counterArg === 'number' ? counterArg : NaN
  if (!Number.isSafeInteger(counter) || counter < 1 || counter > MAX_SUN_COUNTER) throw new ApiError(400, 'BAD_REQUEST', 'counter must be the QR tap\'s counter (a positive integer)')
  const store = getStore()
  const ck = counterKeys(chipHashOf(uid))
  const [issued, act, chk] = await Promise.all([store.get<number>(simCounterKey(uid)), store.get<number>(ck.act), store.get<number>(ck.chk)])
  const used = Math.max(act ?? -1, chk ?? -1)
  return {
    uid: bytesToHex(uid),
    counter,
    consumed: counter <= used,
    superseded: (issued ?? 0) > counter,
    lastUsed: used >= 0 ? used : null,
    lastIssued: typeof issued === 'number' && issued > 0 ? issued : null,
  }
}

/**
 * Static signed URL to write onto a plain NTAG213/215 (not secure: clonable). It lives in the sticker namespace
 * (staticChipHashOf), so it can never prove presence for a secure chip with the same UID. Once a sticker is registered
 * on-chain the server stops issuing URLs for it: only the URL already written to the sticker works.
 */
export async function staticUrl(uidHex: string): Promise<StaticSignResponse> {
  requireSim()
  const uid = hexToBytes(uidHex.replace(/[:\s-]/g, ''))
  if (uid.length < 4 || uid.length > 10) throw new ApiError(400, 'BAD_UID', 'Unexpected UID length')
  if (await fetchItem(staticChipHashOf(uid)))
    throw new ApiError(409, 'STICKER_REGISTERED', 'This sticker is already registered; its URL is not issued again')
  const sig = staticSig(uid)
  return { url: `${appUrl()}/t?uid=${bytesToHex(uid)}&sig=${sig}`, uid: bytesToHex(uid), sig, secure: false }
}
