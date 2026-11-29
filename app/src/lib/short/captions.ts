/**
 * The script of an item's short video (pages/ShortPage.tsx): what it says and when. Captions are on-chain facts only
 * (the Item, its Issuer and its listing), never invented, and a video is made only of a GENUINE item.
 * Pure (no DOM, no three.js), so it is unit-tested in test/short-captions.test.ts.
 */
import { fmtUsdc } from '../format'
import type { Verdict } from '../verdict'

/** The video: 15 s, vertical 9:16, 720 x 1280, 30 fps. */
export const SHORT_SECONDS = 15
export const SHORT_FPS = 30
export const SHORT_WIDTH = 720
export const SHORT_HEIGHT = 1280
/** The 3D turntable runs from 5 s to the end card; without a model the photo runs on until then. */
export const SHORT_MODEL_FROM = 5
export const SHORT_END_FROM = 11

/**
 * Longest caption texts, in characters (code points). The chain allows 40 bytes for an item name and 32 for an
 * issuer name, so these only bite on unexpected input; the renderer also fits each line to its pixel width.
 */
export const NAME_MAX = 40
export const ISSUER_MAX = 32

export const GENUINE_TEXT = 'Genuine · verified on Solana'
export const CLEAN_TEXT = 'No theft report'
export const CTA_TEXT = 'Scan the chip to buy · pay in person'
/** The end line of an item that is not for sale: nothing to buy, but anyone can check it. */
export const VERIFY_TEXT = 'Verify it: scan the TagiFi chip'
export const BRAND_TEXT = 'TagiFi'

/** The on-chain facts a video may state. */
export interface ShortFacts {
  /** Item.name. */
  name: string
  /** verdictOf(item, issuer) (lib/verdict.ts). Only 'genuine' gets a video. */
  verdict: Verdict
  /** Item.status is Stolen. */
  stolen: boolean
  /**
   * Item.stolen_ts: 0 when the item was never reported stolen. It stays set after mark_recovered (with the report's
   * hash), so only 0 backs "No theft report"; unknown (null) or a past report leaves that line out.
   */
  stolenTs?: number | null
  /** A Sale anyone may pay is open for the item (not reserved for one buyer): only then the price and "to buy". */
  listed?: boolean
  /** Issuer.name of the approved issuer that registered the item; null or blank when it could not be read. */
  issuerName?: string | null
  /** Item.transfer_count: 1 after registration, one more per transfer or sale, so the current owner's number. */
  transferCount?: number | null
  /** The listing's USDC price in base units (Sale.price_usdc); null or 0 when the item is not listed in USDC. */
  priceUsdc?: bigint | null
  /** Number format locale of the price (default: the runtime's). */
  locale?: string
}

export type ShortCaptionKind = 'name' | 'genuine' | 'issuer' | 'owner' | 'clean' | 'price' | 'cta' | 'brand'

/** One caption: `text` is on screen from t0 to t1 (seconds, within 0..SHORT_SECONDS). */
export interface ShortCaption {
  t0: number
  t1: number
  text: string
  kind: ShortCaptionKind
}

/** Thrown by buildShortCaptions for an item that is not GENUINE: `message` says why, in words for the user. */
export class ShortRefusedError extends Error {
  readonly verdict: Verdict
  constructor(verdict: Verdict, message: string) {
    super(message)
    this.name = 'ShortRefusedError'
    this.verdict = verdict
  }
}

/** Why no video can be made of this item, or null when it can (GENUINE and not reported stolen). */
export function shortRefusal(f: Pick<ShortFacts, 'verdict' | 'stolen'>): string | null {
  if (f.stolen || f.verdict === 'stolen') return 'This item is reported stolen. TagiFi makes videos only of genuine items.'
  if (f.verdict === 'unapproved')
    return 'This item was registered by an issuer TagiFi has not approved, so it cannot be shown as genuine. TagiFi makes videos only of genuine items.'
  if (f.verdict !== 'genuine') return 'This item is not registered on TagiFi. TagiFi makes videos only of genuine items.'
  return null
}

// control characters, bidi overrides and zero-width marks: a name must read the same on screen as on chain
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/g

/** One line of plain text: hidden and control characters become spaces, runs of space collapse. */
export const cleanText = (s: string | null | undefined): string => (s ?? '').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim()

/** At most `max` characters (code points, so emoji and accents stay whole); longer text ends with an ellipsis. */
export function truncate(s: string, max: number): string {
  const cps = Array.from(s)
  if (cps.length <= max) return s
  return `${cps.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`
}

const r2 = (x: number) => Math.round(x * 100) / 100

/** "Owner #N" only for a whole number of owners >= 1. */
const ownerNumber = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null)

/** "25 USDC", or null when there is no USDC price. */
export function priceCaption(priceUsdc: bigint | null | undefined, locale?: string): string | null {
  return typeof priceUsdc === 'bigint' && priceUsdc > 0n ? `${fmtUsdc(priceUsdc, locale)} USDC` : null
}

/**
 * The captions of the video, in order of appearance:
 * - 0.4 s to the end card: the item name (the title of the lower third), with the GENUINE line from 0.9 s;
 * - from 1.6 s, one at a time: the approved issuer, "Owner #N", "No theft report" (never reported: stolenTs 0);
 * - the end card (11 s to 15 s): for a listed item the USDC price and "Scan the chip to buy · pay in person", else
 *   "Verify it: scan the TagiFi chip"; the TagiFi name.
 * A fact that is not known (no issuer name, no owner count, no USDC price, no theft-report status) is left out, never
 * guessed.
 * Throws ShortRefusedError for an item that is not GENUINE.
 */
export function buildShortCaptions(f: ShortFacts): ShortCaption[] {
  const refused = shortRefusal(f)
  if (refused) throw new ShortRefusedError(f.stolen ? 'stolen' : f.verdict, refused)

  const out: ShortCaption[] = []
  const factsEnd = SHORT_END_FROM - 0.2
  const name = truncate(cleanText(f.name), NAME_MAX)
  if (name) out.push({ t0: 0.4, t1: factsEnd, text: name, kind: 'name' })
  out.push({ t0: 0.9, t1: factsEnd, text: GENUINE_TEXT, kind: 'genuine' })

  const facts: Array<Pick<ShortCaption, 'text' | 'kind'>> = []
  const issuer = truncate(cleanText(f.issuerName), ISSUER_MAX)
  if (issuer) facts.push({ text: `Registered by ${issuer}`, kind: 'issuer' })
  const n = ownerNumber(f.transferCount)
  if (n !== null) facts.push({ text: `Owner #${n}`, kind: 'owner' })
  if (f.stolenTs === 0) facts.push({ text: CLEAN_TEXT, kind: 'clean' })
  const from = 1.6
  const slot = (factsEnd - from) / facts.length
  facts.forEach((c, i) => out.push({ ...c, t0: r2(from + i * slot), t1: r2(i === facts.length - 1 ? factsEnd : from + (i + 1) * slot) }))

  const listed = f.listed === true
  const price = listed ? priceCaption(f.priceUsdc, f.locale) : null
  if (price) out.push({ t0: SHORT_END_FROM + 0.3, t1: SHORT_SECONDS, text: price, kind: 'price' })
  out.push({ t0: SHORT_END_FROM + 0.7, t1: SHORT_SECONDS, text: listed ? CTA_TEXT : VERIFY_TEXT, kind: 'cta' })
  out.push({ t0: SHORT_END_FROM + 1.1, t1: SHORT_SECONDS, text: BRAND_TEXT, kind: 'brand' })
  return out
}

export interface ShortSpan {
  t0: number
  t1: number
}
export interface ShortSegments {
  /** The photo (or, without one, the brand field and the category icon), slowly panned and zoomed. */
  photo: ShortSpan
  /** One turn of the 3D scan, or null when the item has no model. */
  model: ShortSpan | null
  /** Price, call to action, TagiFi. */
  end: ShortSpan
}

/** The three parts of the video. Without a 3D model the photo runs to the end card. */
export function shortSegments(has3d: boolean): ShortSegments {
  return {
    photo: { t0: 0, t1: has3d ? SHORT_MODEL_FROM : SHORT_END_FROM },
    model: has3d ? { t0: SHORT_MODEL_FROM, t1: SHORT_END_FROM } : null,
    end: { t0: SHORT_END_FROM, t1: SHORT_SECONDS },
  }
}

/**
 * Opacity of a caption at time t: fades in over `fade` seconds after t0 and out over `fade` seconds before t1; a
 * caption that lasts to the end of the video stays on.
 */
export function captionAlpha(c: ShortSpan, t: number, fade = 0.35): number {
  if (t < c.t0 || t > c.t1) return 0
  const fin = Math.min(1, (t - c.t0) / fade)
  const fout = c.t1 >= SHORT_SECONDS ? 1 : Math.min(1, (c.t1 - t) / fade)
  return Math.max(0, Math.min(fin, fout))
}

/** The text that goes with a shared video or link: name, GENUINE line and price, all from the captions. */
export function shortShareText(captions: readonly ShortCaption[]): string {
  const pick = (k: ShortCaptionKind) => captions.find((c) => c.kind === k)?.text
  return [pick('name'), pick('genuine'), pick('price')].filter(Boolean).join(' — ')
}
