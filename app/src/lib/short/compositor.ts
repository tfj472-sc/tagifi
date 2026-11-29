/**
 * Draws one frame of an item's short video on a 720 x 1280 2D canvas (the one the recorder captures): the blurred
 * item photo behind everything (the app's event-page look), the media card (the photo, slowly panned and zoomed,
 * then the 3D scan turning, or the brand field and the category icon when there is no photo), the frosted lower
 * third with the captions, and the end card. Text is drawn with fillText only. Captions stay inside the safe area
 * (12 % top, 20 % bottom) that TikTok, Reels and WhatsApp Status cover with their own buttons.
 */
import { BRAND, PAGE_BG, tokens, type ResolvedMode } from '../../providers/theme'
import { SHORT_HEIGHT as H, SHORT_SECONDS, SHORT_WIDTH as W, captionAlpha, type ShortCaption, type ShortCaptionKind, type ShortSegments } from './captions'
import { fitFontSize, fitPrice, wrapText } from './layout'

export { wrapText } from './layout'

export interface ShortImage {
  image: CanvasImageSource
  width: number
  height: number
}

/** A model that renders itself to `canvas` at a turn of `progress` (lib/short/turntable.ts). */
export interface ShortModel {
  canvas: HTMLCanvasElement
  render: (progress: number) => void
}

export interface ShortAssets {
  /** The item's photos (the app stores one today); none: the brand field and the category icon. */
  photos: ShortImage[]
  /** The TagiFi icon, for the wordmark. */
  logo: ShortImage | null
  /** SVG path data (24 x 24 viewBox) of the item's category icon (components/CategoryIcon.tsx). */
  iconPaths: string[]
  model: ShortModel | null
}

export interface ShortScene {
  captions: ShortCaption[]
  segments: ShortSegments
  mode: ResolvedMode
}

export const SHORT_FONT = '"EB Garamond", Garamond, "Iowan Old Style", Georgia, serif'
/** The font faces the frames use: load them all (document.fonts.load) before the first frame. */
export const SHORT_FONTS = [400, 500, 600, 700].map((w) => `${w} 40px ${SHORT_FONT}`)

const SAFE_TOP = Math.round(H * 0.12)
const SAFE_BOTTOM = Math.round(H * 0.8)
const CARD = { x: 60, y: 176, size: 600, r: 34 }
const PANEL_X = 40
const PANEL_W = W - 2 * PANEL_X
const PANEL_BOTTOM = SAFE_BOTTOM - 22
const PAD = 30

const F = {
  name: `600 54px ${SHORT_FONT}`,
  fact: `400 34px ${SHORT_FONT}`,
  badge: `600 27px ${SHORT_FONT}`,
  mark: `700 27px ${SHORT_FONT}`,
  price: `600 96px ${SHORT_FONT}`,
  /** a fact line: 34 px, smaller for a long one (an issuer name of 32 characters) */
  factAt: (px: number) => `400 ${px}px ${SHORT_FONT}`,
  priceAt: (px: number) => `600 ${px}px ${SHORT_FONT}`,
  cta: `500 40px ${SHORT_FONT}`,
  brand: `700 46px ${SHORT_FONT}`,
}

interface Palette {
  ink: string
  ink2: string
  border: string
  panel: string
  tint: string
  chip: string
  ok: string
  okBg: string
  okInk: string
  stage: [string, string]
}
const palette = (mode: ResolvedMode): Palette => {
  const k = tokens(mode)
  return mode === 'dark'
    ? { ink: k.ink, ink2: k.ink2, border: 'rgba(255, 255, 255, 0.14)', panel: 'rgba(22, 17, 34, 0.6)', tint: 'rgba(13, 10, 21, 0.46)', chip: 'rgba(26, 21, 39, 0.78)', ok: '#5ff2b0', okBg: 'rgba(20, 241, 149, 0.16)', okInk: '#0e0b16', stage: ['#1b1626', '#0f0c17'] }
    : { ink: k.ink, ink2: k.ink2, border: 'rgba(22, 18, 31, 0.1)', panel: 'rgba(255, 255, 255, 0.66)', tint: 'rgba(248, 246, 252, 0.4)', chip: 'rgba(255, 255, 255, 0.82)', ok: '#05603f', okBg: 'rgba(6, 122, 82, 0.13)', okInk: '#ffffff', stage: ['#eeeaf6', '#dcd6ea'] }
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (a: number, b: number, t: number) => {
  const x = clamp01((t - a) / (b - a))
  return x * x * (3 - 2 * x)
}
const easeInOut = (x: number) => 0.5 - Math.cos(Math.PI * clamp01(x)) / 2
const lerp = (a: number, b: number, k: number) => a + (b - a) * k

function canvas2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  const g = c.getContext('2d')
  if (!g) throw new Error('This browser cannot draw the video (no 2D canvas).')
  return [c, g]
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  g.beginPath()
  g.moveTo(x + rr, y)
  g.arcTo(x + w, y, x + w, y + h, rr)
  g.arcTo(x + w, y + h, x, y + h, rr)
  g.arcTo(x, y + h, x, y, rr)
  g.arcTo(x, y, x + w, y, rr)
  g.closePath()
}

/** Draw `img` to cover the box, zoomed by `zoom` and panned by (px, py) in 0..1 across what overflows. */
function cover(g: CanvasRenderingContext2D, img: ShortImage, x: number, y: number, w: number, h: number, zoom = 1, px = 0.5, py = 0.5) {
  const s = Math.max(w / img.width, h / img.height) * zoom
  const dw = img.width * s
  const dh = img.height * s
  g.drawImage(img.image, x - (dw - w) * px, y - (dh - h) * py, dw, dh)
}

/** A soft blur of `src` by drawing it small and scaling it back up (works where ctx.filter does not: Safari). */
function blurred(src: (g: CanvasRenderingContext2D, w: number, h: number) => void, w: number, h: number, factor: number): HTMLCanvasElement {
  const [tiny, gt] = canvas2d(w / factor, h / factor)
  gt.imageSmoothingQuality = 'high'
  src(gt, tiny.width, tiny.height)
  const [mid, gm] = canvas2d(w / 4, h / 4)
  gm.imageSmoothingQuality = 'high'
  gm.drawImage(tiny, 0, 0, mid.width, mid.height)
  return mid
}

export interface Compositor {
  /** Draw the frame at t seconds (0..SHORT_SECONDS). */
  draw: (t: number) => void
}

export function createCompositor(canvas: HTMLCanvasElement, assets: ShortAssets, scene: ShortScene): Compositor {
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('This browser cannot draw the video (no 2D canvas).')
  const g: CanvasRenderingContext2D = ctx
  // the per-frame context keeps the default smoothing ('low'): 'high' made every frame's scaled draws (the backdrop,
  // the photo, the frost panels) cost 85-130 ms of GPU time in Chrome, so the recording ran at 7-10 fps instead of 30.
  // Only the one-off blur canvases (blurred, frost helpers) draw with 'high'.
  const pal = palette(scene.mode)
  const dark = scene.mode === 'dark'
  const photos = assets.photos
  const { segments } = scene
  const cap = (k: ShortCaptionKind) => scene.captions.find((c) => c.kind === k)
  const facts = scene.captions.filter((c) => c.kind === 'issuer' || c.kind === 'owner' || c.kind === 'clean')

  // ---- the backdrop, made once: the photo blurred and tinted, or the calm brand field ----
  const backdrop = blurred(
    (b, w, h) => {
      b.fillStyle = PAGE_BG[scene.mode]
      b.fillRect(0, 0, w, h)
      if (photos[0]) {
        cover(b, photos[0], 0, 0, w, h)
        return
      }
      const glow = (c: string, a: number, cx: number, cy: number, r: number) => {
        const gr = b.createRadialGradient(cx * w, cy * h, 0, cx * w, cy * h, r * w)
        gr.addColorStop(0, withA(c, a))
        gr.addColorStop(1, withA(c, 0))
        b.fillStyle = gr
        b.fillRect(0, 0, w, h)
      }
      glow(BRAND.purple, dark ? 0.5 : 0.36, 0.1, 0.05, 1.1)
      glow(BRAND.green, dark ? 0.22 : 0.3, 0.95, 0.2, 0.9)
      glow(BRAND.purple, dark ? 0.3 : 0.22, 0.7, 0.95, 1.1)
      glow(BRAND.green, dark ? 0.16 : 0.2, 0.05, 0.85, 0.8)
    },
    W,
    H,
    photos[0] ? 24 : 8,
  )

  // ---- frosted panels: what is under them, blurred, with a translucent tint and a hairline ----
  const [fTiny, gfTiny] = canvas2d(W / 14, H / 14)
  const [fMid, gfMid] = canvas2d(W / 4, H / 4)
  gfTiny.imageSmoothingQuality = 'high'
  gfMid.imageSmoothingQuality = 'high'
  const frost = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
    const tw = Math.max(1, Math.round(w / 14))
    const th = Math.max(1, Math.round(h / 14))
    const mw = Math.max(1, Math.round(w / 4))
    const mh = Math.max(1, Math.round(h / 4))
    gfTiny.clearRect(0, 0, fTiny.width, fTiny.height)
    gfTiny.drawImage(canvas, x, y, w, h, 0, 0, tw, th)
    gfMid.clearRect(0, 0, fMid.width, fMid.height)
    gfMid.drawImage(fTiny, 0, 0, tw, th, 0, 0, mw, mh)
    g.save()
    roundRect(g, x, y, w, h, r)
    g.clip()
    g.drawImage(fMid, 0, 0, mw, mh, x - 2, y - 2, w + 4, h + 4)
    g.fillStyle = fill
    g.fillRect(x, y, w, h)
    g.restore()
    roundRect(g, x + 0.5, y + 0.5, w - 1, h - 1, r)
    g.strokeStyle = pal.border
    g.lineWidth = 1.5
    g.stroke()
  }

  // ---- text laid out once (the fonts are loaded before the compositor is made) ----
  g.font = F.name
  const name = cap('name')
  const nameLines = name ? wrapText(g, name.text, PANEL_W - 2 * PAD, 2) : []
  // each fact on one line at 34 px, smaller (down to 26 px) when long, else on two lines: the whole on-chain name shows
  const FACT_W = PANEL_W - 2 * PAD
  const factLayout = new Map(
    facts.map((c) => {
      const px = fitFontSize(g, c.text, FACT_W, F.factAt, 34, 26)
      if (px !== null) return [c, { px, lines: [c.text] }]
      g.font = F.factAt(28)
      return [c, { px: 28, lines: wrapText(g, c.text, FACT_W, 2) }]
    }),
  )
  const factLh = (px: number) => Math.round(px * 1.3)
  g.font = F.cta
  const cta = cap('cta')
  // "Scan the chip to buy · pay in person": on two lines, it breaks at the dot rather than mid-phrase
  const ctaW = PANEL_W - 2 * PAD - 20
  const ctaParts = cta ? cta.text.split(' · ') : []
  const ctaLines = !cta
    ? []
    : g.measureText(cta.text).width <= ctaW || ctaParts.length < 2
      ? wrapText(g, cta.text, ctaW, 2)
      : [ctaParts[0], ctaParts.slice(1).join(' · ')].map((l) => wrapText(g, l, ctaW, 1)[0] ?? '')
  // the price is never cut: smaller, or the amount over its unit, or (beyond any real price) left out
  const price = cap('price')
  const priceFit = price ? fitPrice(g, price.text, PANEL_W - 2 * PAD, F.priceAt, 96, 40) : null
  const priceLines = priceFit?.lines ?? []
  const PRICE_LH = priceFit ? Math.round(priceFit.px * 1.125) : 0
  const genuine = cap('genuine')
  const brand = cap('brand')

  const icon = assets.iconPaths.length && typeof Path2D !== 'undefined' ? assets.iconPaths.map((d) => new Path2D(d)) : []

  // the lower third: badge row, name (1 or 2 lines), the fact line
  const BADGE_H = 48
  const NAME_LH = 62
  const FACT_LH = 44
  // the facts take turns in one slot: as tall as the tallest
  const factH = Math.max(FACT_LH, ...[...factLayout.values()].map((f) => f.lines.length * factLh(f.px)))
  const panelH = PAD + BADGE_H + (nameLines.length ? 18 + nameLines.length * NAME_LH : 0) + (facts.length ? 10 + factH : 0) + PAD - 4
  const panelY = PANEL_BOTTOM - panelH

  // the end card's panel
  const CTA_LH = 52
  const BRAND_H = 60
  const endH = 2 * 38 + (priceLines.length ? priceLines.length * PRICE_LH + 14 : 0) + ctaLines.length * CTA_LH + 34 + BRAND_H
  const endY = PANEL_BOTTOM - endH
  // where the media card goes on the end card: centred in the space above the panel
  const endSize = Math.min(380, endY - 24 - SAFE_TOP)
  const endCard = { x: (W - endSize) / 2, y: SAFE_TOP + (endY - 24 - SAFE_TOP - endSize) / 2, size: endSize }

  const photoEnd = segments.photo.t1
  const model = segments.model && assets.model ? { ...segments.model, m: assets.model } : null
  const endFrom = segments.end.t0

  function drawPhoto(t: number, x: number, y: number, s: number) {
    const n = photos.length
    const span = photoEnd / n
    for (let i = 0; i < n; i++) {
      const a0 = i * span
      // each photo pans across its share of the photo segment; the next one fades in over the last 0.5 s
      const alpha = i === 0 ? 1 : smooth(a0 - 0.25, a0 + 0.25, t)
      if (alpha <= 0) break
      const p = easeInOut((t - a0) / span)
      g.globalAlpha = alpha
      cover(g, photos[i], x, y, s, s, lerp(1.04, 1.2, p), lerp(0.12, 0.88, p), lerp(0.6, 0.4, p))
    }
    g.globalAlpha = 1
  }

  function drawPlaceholder(x: number, y: number, s: number) {
    const gr = g.createLinearGradient(x, y, x + s, y + s)
    gr.addColorStop(0, withA(BRAND.purple, dark ? 0.55 : 0.32))
    gr.addColorStop(1, withA(BRAND.green, dark ? 0.35 : 0.3))
    g.fillStyle = dark ? '#171224' : '#f3effa'
    g.fillRect(x, y, s, s)
    g.fillStyle = gr
    g.fillRect(x, y, s, s)
    if (!icon.length) return
    const k = (s * 0.42) / 24
    g.save()
    g.translate(x + (s - 24 * k) / 2, y + (s - 24 * k) / 2)
    g.scale(k, k)
    g.fillStyle = dark ? 'rgba(245, 242, 251, 0.7)' : 'rgba(22, 18, 31, 0.5)'
    for (const p of icon) g.fill(p)
    g.restore()
  }

  function drawStage(x: number, y: number, s: number) {
    const gr = g.createLinearGradient(x, y, x, y + s)
    gr.addColorStop(0, pal.stage[0])
    gr.addColorStop(1, pal.stage[1])
    g.fillStyle = gr
    g.fillRect(x, y, s, s)
    const glow = g.createRadialGradient(x + s / 2, y + s * 0.42, 0, x + s / 2, y + s * 0.42, s * 0.6)
    glow.addColorStop(0, dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(255, 255, 255, 0.9)')
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)')
    g.fillStyle = glow
    g.fillRect(x, y, s, s)
  }

  function drawCard(t: number) {
    const k = easeInOut(smooth(endFrom - 0.1, endFrom + 0.6, t))
    const x = lerp(CARD.x, endCard.x, k)
    const y = lerp(CARD.y, endCard.y, k)
    const s = lerp(CARD.size, endCard.size, k)
    const r = lerp(CARD.r, 28, k)

    // soft shadow under the card
    g.save()
    g.shadowColor = dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(30, 16, 60, 0.18)'
    g.shadowBlur = 48
    g.shadowOffsetY = 16
    roundRect(g, x, y, s, s, r)
    g.fillStyle = dark ? '#120e1c' : '#ffffff'
    g.fill()
    g.restore()

    g.save()
    roundRect(g, x, y, s, s, r)
    g.clip()
    if (photos.length) drawPhoto(t, x, y, s)
    else drawPlaceholder(x, y, s)
    if (model) {
      // the model fades in over the photo at 5 s; on the end card the photo comes back (if there is one)
      const back = photos.length ? smooth(model.t1 - 0.25, model.t1 + 0.25, t) : 0
      const a = smooth(model.t0 - 0.25, model.t0 + 0.25, t) * (1 - back)
      if (a > 0) {
        g.globalAlpha = a
        drawStage(x, y, s)
        model.m.render(clamp01((t - model.t0) / (model.t1 - model.t0)))
        g.drawImage(model.m.canvas, x, y, s, s)
        g.globalAlpha = 1
      }
    }
    // the TagiFi wordmark in the card's corner until the end card
    const markA = 1 - smooth(endFrom - 0.3, endFrom + 0.1, t)
    if (markA > 0) {
      g.globalAlpha = markA
      g.font = F.mark
      const tw = g.measureText('TagiFi').width
      const logo = assets.logo ? 30 : 0
      const w = 16 + logo + (logo ? 10 : 0) + tw + 18
      roundRect(g, x + 20, y + 20, w, 48, 24)
      g.fillStyle = pal.chip
      g.fill()
      if (assets.logo) {
        g.save()
        roundRect(g, x + 36, y + 29, 30, 30, 8)
        g.clip()
        g.drawImage(assets.logo.image, x + 36, y + 29, 30, 30)
        g.restore()
      }
      g.fillStyle = pal.ink
      g.textBaseline = 'middle'
      g.fillText('TagiFi', x + 36 + logo + (logo ? 10 : 0), y + 45)
      g.globalAlpha = 1
    }
    g.restore()
    roundRect(g, x + 0.5, y + 0.5, s - 1, s - 1, r)
    g.strokeStyle = pal.border
    g.lineWidth = 1.5
    g.stroke()
  }

  function drawCheck(cx: number, cy: number, r: number) {
    g.beginPath()
    g.arc(cx, cy, r, 0, Math.PI * 2)
    g.fillStyle = pal.ok
    g.fill()
    g.beginPath()
    g.moveTo(cx - r * 0.45, cy + r * 0.02)
    g.lineTo(cx - r * 0.12, cy + r * 0.36)
    g.lineTo(cx + r * 0.5, cy - r * 0.34)
    g.strokeStyle = pal.okInk
    g.lineWidth = r * 0.26
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.stroke()
  }

  function drawLowerThird(t: number) {
    const a = Math.max(name ? captionAlpha(name, t) : 0, genuine ? captionAlpha(genuine, t) : 0)
    if (a <= 0) return
    const slide = (1 - a) * 18
    const y0 = panelY + slide
    g.globalAlpha = a
    frost(PANEL_X, y0, PANEL_W, panelH, 30, pal.panel)
    g.textBaseline = 'alphabetic'
    let y = y0 + PAD
    if (genuine) {
      g.globalAlpha = captionAlpha(genuine, t)
      g.font = F.badge
      const tw = g.measureText(genuine.text).width
      roundRect(g, PANEL_X + PAD, y, 14 + 30 + 10 + tw + 20, BADGE_H, BADGE_H / 2)
      g.fillStyle = pal.okBg
      g.fill()
      drawCheck(PANEL_X + PAD + 14 + 15, y + BADGE_H / 2, 15)
      g.fillStyle = pal.ok
      g.textBaseline = 'middle'
      g.fillText(genuine.text, PANEL_X + PAD + 14 + 30 + 10, y + BADGE_H / 2 + 1)
      g.textBaseline = 'alphabetic'
    }
    y += BADGE_H
    if (name && nameLines.length) {
      g.globalAlpha = captionAlpha(name, t)
      g.font = F.name
      g.fillStyle = pal.ink
      y += 18
      for (const line of nameLines) {
        g.fillText(line, PANEL_X + PAD, y + NAME_LH - 14)
        y += NAME_LH
      }
    }
    if (facts.length) {
      y += 10
      g.fillStyle = pal.ink2
      for (const f of facts) {
        const fa = captionAlpha(f, t)
        if (fa <= 0) continue
        const lay = factLayout.get(f)
        if (!lay) continue
        g.globalAlpha = fa
        g.font = F.factAt(lay.px)
        const lh = factLh(lay.px)
        lay.lines.forEach((line, i) => g.fillText(line, PANEL_X + PAD, y + Math.max(FACT_LH, lh) - 10 + i * lh + (1 - fa) * 10))
      }
    }
    g.globalAlpha = 1
  }

  function drawEndCard(t: number) {
    const a = smooth(endFrom, endFrom + 0.45, t)
    if (a <= 0) return
    const y0 = endY + (1 - a) * 24
    g.globalAlpha = a
    frost(PANEL_X, y0, PANEL_W, endH, 32, pal.panel)
    g.textAlign = 'center'
    g.textBaseline = 'alphabetic'
    const cx = W / 2
    let y = y0 + 38
    if (price && priceFit) {
      g.globalAlpha = captionAlpha(price, t)
      g.font = F.priceAt(priceFit.px)
      g.fillStyle = pal.ink
      for (const line of priceLines) {
        g.fillText(line, cx, y + PRICE_LH - Math.round(PRICE_LH * 0.24))
        y += PRICE_LH
      }
      y += 14
    }
    if (cta) {
      g.globalAlpha = captionAlpha(cta, t)
      g.font = F.cta
      g.fillStyle = pal.ink2
      for (const line of ctaLines) {
        g.fillText(line, cx, y + CTA_LH - 14)
        y += CTA_LH
      }
    }
    y += 34
    if (brand) {
      g.globalAlpha = captionAlpha(brand, t)
      g.font = F.brand
      const tw = g.measureText(brand.text).width
      const logo = assets.logo ? 52 : 0
      const w = logo + (logo ? 14 : 0) + tw
      const x = cx - w / 2
      if (assets.logo) {
        g.save()
        roundRect(g, x, y + (BRAND_H - logo) / 2, logo, logo, 13)
        g.clip()
        g.drawImage(assets.logo.image, x, y + (BRAND_H - logo) / 2, logo, logo)
        g.restore()
      }
      g.fillStyle = pal.ink
      g.textAlign = 'left'
      g.textBaseline = 'middle'
      g.fillText(brand.text, x + logo + (logo ? 14 : 0), y + BRAND_H / 2 + 2)
    }
    g.textAlign = 'left'
    g.textBaseline = 'alphabetic'
    g.globalAlpha = 1
  }

  return {
    draw: (t0: number) => {
      const t = Math.min(SHORT_SECONDS, Math.max(0, t0))
      g.globalAlpha = 1
      g.fillStyle = PAGE_BG[scene.mode]
      g.fillRect(0, 0, W, H)
      // the backdrop drifts for the whole video: every frame differs, so the recorder never stalls on a still
      const z = lerp(1.08, 1.18, t / SHORT_SECONDS)
      const bw = W * z
      const bh = H * z
      g.drawImage(backdrop, (W - bw) / 2 + lerp(-12, 12, t / SHORT_SECONDS), (H - bh) / 2, bw, bh)
      g.fillStyle = pal.tint
      g.fillRect(0, 0, W, H)
      drawCard(t)
      drawLowerThird(t)
      drawEndCard(t)
    },
  }
}

/** `color` (#rrggbb) at opacity a. */
function withA(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}
