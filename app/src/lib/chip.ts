/**
 * The query parameters of each chip kind's URL: NTAG 424 DNA (SUN) first, then the plain sticker. Same list and order
 * as the API's chip schemes (CHIP_SCHEMES in app/api/_lib/chips/registry.ts; test/api.test.ts checks they agree).
 */
export const CHIP_PARAM_SETS: readonly (readonly string[])[] = [
  ['picc', 'cmac'],
  ['uid', 'sig'],
]

/** Turn whatever a chip / user gives us (full URL, "t?picc=..", or bare query) into the chip query string. */
export function chipQuery(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const q = s.includes('?') ? s.slice(s.indexOf('?') + 1) : s
  const p = new URLSearchParams(q.split('#')[0])
  const set = CHIP_PARAM_SETS.find((keys) => keys.every((k) => p.get(k)))
  return set ? set.map((k) => `${k}=${p.get(k)}`).join('&') : null
}

/** The query parameters that make a chip URL a one-time bearer token. */
const CHIP_PARAMS = CHIP_PARAM_SETS.flat()

/**
 * `href` without its chip parameters, both in the query (`/t?picc=..`) and in the hash route's query
 * (`#/t?picc=..`), with `extra` added to the hash route's query. The tap page puts this in the address bar once the
 * tap is verified, so the spent URL does not stay in the history entry or reach scripts that read the page URL.
 */
export function scrubChipParams(href: string, extra: Record<string, string> = {}): string {
  const u = new URL(href)
  if (CHIP_PARAMS.some((k) => u.searchParams.has(k))) for (const k of CHIP_PARAMS) u.searchParams.delete(k)
  const h = u.hash.replace(/^#/, '')
  const i = h.indexOf('?')
  if (i >= 0 || Object.keys(extra).length) {
    const path = i >= 0 ? h.slice(0, i) : h
    const p = new URLSearchParams(i >= 0 ? h.slice(i + 1) : '')
    for (const k of CHIP_PARAMS) p.delete(k)
    for (const [k, v] of Object.entries(extra)) p.set(k, v)
    const qs = p.toString()
    u.hash = qs ? `${path}?${qs}` : path
  }
  return u.toString()
}

/** The tap page link of a chip query, for "Copy link" (to paste into a wallet app's browser). */
export const chipLink = (origin: string, query: string): string => `${origin}/#/t?${query}`

/** Simulator chips have UIDs that start with 0xFE (app/api/_lib/chips/virtual.ts); real NXP UIDs start with 0x04. */
export const VIRTUAL_UID_PREFIX_HEX = 'fe'

/** Whether a UID (hex, 7 bytes) is a simulator chip's. */
export const isVirtualUid = (uid: string): boolean => /^fe[0-9a-f]{12}$/i.test(uid.trim())

/**
 * The virtual chip of an item, from the virtual chips this browser knows (useSimChips): the one whose chip hash is
 * the item's. Undefined for a real chip, or for a virtual chip minted in another browser (its UID is not known here).
 */
export function virtualChipOf<C extends { uid: string; chipHash: string }>(chips: readonly C[], itemChipHash: string): C | undefined {
  const h = itemChipHash.toLowerCase()
  return chips.find((c) => c.chipHash.toLowerCase() === h && isVirtualUid(c.uid))
}

interface NdefRecord {
  recordType: string
  encoding?: string
  data?: DataView
}
interface NdefReadingEvent extends Event {
  serialNumber?: string
  message: { records: NdefRecord[] }
}
interface NdefReaderLike extends EventTarget {
  scan(opts?: { signal?: AbortSignal }): Promise<void>
  write(msg: unknown, opts?: { overwrite?: boolean }): Promise<void>
}
const readerCtor = (): (new () => NdefReaderLike) | undefined =>
  (window as unknown as { NDEFReader?: new () => NdefReaderLike }).NDEFReader

export const nfcSupported = () => typeof window !== 'undefined' && !!readerCtor()

/** Resolve with the first NDEF reading of a tag (scan stops when `signal` aborts). */
function readTag(signal: AbortSignal): Promise<NdefReadingEvent> {
  return new Promise((resolve, reject) => {
    const Ctor = readerCtor()
    if (!Ctor) return reject(new Error('Web NFC is not available in this browser'))
    if (signal.aborted) return reject(new Error('NFC scan cancelled'))
    signal.addEventListener('abort', () => reject(new Error('NFC scan cancelled')), { once: true })
    const reader = new Ctor()
    reader.addEventListener('reading', (ev) => resolve(ev as NdefReadingEvent))
    reader.addEventListener('readingerror', () => reject(new Error('Could not read this tag. Try again.')))
    reader.scan({ signal }).catch(reject)
  })
}

/** Resolve with the first URL (or text) record read from an NFC tag. */
export async function readNfcUrl(signal: AbortSignal): Promise<string> {
  const ev = await readTag(signal)
  for (const r of ev.message.records) {
    // Web NFC hands over the decoded payload: the full URL for "url", the bare text (no status/lang bytes) for "text".
    if ((r.recordType === 'url' || r.recordType === 'absolute-url' || r.recordType === 'text') && r.data)
      return new TextDecoder(r.encoding || 'utf-8').decode(r.data)
  }
  throw new Error('This tag holds no URL. Is it a TagiFi chip?')
}

/** UID (serial number) of the tag, as hex without separators, e.g. "04a1b2c3d4e580". */
export async function readNfcSerial(signal: AbortSignal): Promise<string> {
  const ev = await readTag(signal)
  const hex = (ev.serialNumber ?? '').replace(/[^0-9a-fA-F]/g, '').toLowerCase()
  if (!hex) throw new Error('This tag did not report a serial number')
  return hex
}

export async function writeNfcUrl(url: string): Promise<void> {
  const Ctor = readerCtor()
  if (!Ctor) throw new Error('Web NFC is not available in this browser (use Android Chrome)')
  await new Ctor().write({ records: [{ recordType: 'url', data: url }] }, { overwrite: true })
}
