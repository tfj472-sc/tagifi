/**
 * Text layout of the short video's frames (compositor.ts): wrapping and fitting by measured width. Pure: it needs
 * only something that measures text in the current font (a CanvasRenderingContext2D, or a fake in the tests).
 */

/** What the layout needs of a 2D context. */
export interface TextMeasurer {
  font: string
  measureText(text: string): { width: number }
}

// a long word breaks preferably right after one of these (model numbers, "Brand·Model")
const BREAK_AFTER = new Set(['-', '‐', '–', '—', '·', '/', '_', '.', ',', '・', '、', '。'])

/**
 * Greedy word wrap to at most `maxLines` lines of `maxWidth` px. A word wider than a line (a model number, or text
 * with no spaces such as Japanese or Chinese) is broken by code points, after a hyphen or dot where one is near the
 * end. Only text that still does not fit in `maxLines` ends with an ellipsis, on the last line.
 */
export function wrapText(g: TextMeasurer, text: string, maxWidth: number, maxLines: number): string[] {
  // a break after a hyphen can push the rest past the last line: then break as late as possible instead
  const nice = wrapOnce(g, text, maxWidth, maxLines, true)
  return nice.cut ? wrapOnce(g, text, maxWidth, maxLines, false).lines : nice.lines
}

function wrapOnce(g: TextMeasurer, text: string, maxWidth: number, maxLines: number, preferBreakChars: boolean): { lines: string[]; cut: boolean } {
  const fits = (s: string) => g.measureText(s).width <= maxWidth
  const ellipsize = (s: string) => {
    if (fits(s)) return s
    const cps = Array.from(s)
    while (cps.length && !fits(`${cps.join('').trimEnd()}…`)) cps.pop()
    return `${cps.join('').trimEnd()}…`
  }
  const words = text.split(' ').filter(Boolean)
  const lines: string[] = []
  // the line being filled is the last one allowed: it takes the rest of the text, ellipsized
  const last = () => lines.length >= maxLines - 1
  const finish = (rest: string) => ({ lines: [...lines, ellipsize(rest)], cut: true })
  if (maxLines < 1) return { lines: [], cut: text.trim() !== '' }
  let cur = ''
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const next = cur ? `${cur} ${w}` : w
    if (fits(next)) {
      cur = next
      continue
    }
    if (last()) return finish([next, ...words.slice(i + 1)].join(' '))
    if (cur) {
      lines.push(cur)
      if (fits(w)) {
        cur = w
        continue
      }
    }
    // w alone is wider than a line: break it by code points
    let cps = Array.from(w)
    for (;;) {
      const rest = cps.join('')
      if (fits(rest)) {
        cur = rest
        break
      }
      if (last()) return finish([rest, ...words.slice(i + 1)].join(' '))
      let n = 1
      while (n < cps.length && fits(cps.slice(0, n + 1).join(''))) n++
      // prefer a break right after a hyphen or dot in the last third of the piece
      if (preferBreakChars)
        for (let k = n - 1; k >= Math.ceil((n * 2) / 3) - 1 && k > 0; k--)
          if (BREAK_AFTER.has(cps[k])) {
            n = k + 1
            break
          }
      lines.push(cps.slice(0, n).join(''))
      cps = cps.slice(n)
    }
  }
  if (cur) lines.push(cur)
  return { lines, cut: false }
}

/**
 * The largest font size from `maxPx` down to `minPx` (in steps of `stepPx`) at which `text` fits `maxWidth` on one
 * line, or null when it does not fit even at `minPx`. `font(px)` gives the CSS font; g.font is left at the answer.
 */
export function fitFontSize(g: TextMeasurer, text: string, maxWidth: number, font: (px: number) => string, maxPx: number, minPx: number, stepPx = 2): number | null {
  for (let px = maxPx; px >= minPx; px -= stepPx) {
    g.font = font(px)
    if (g.measureText(text).width <= maxWidth) return px
  }
  return null
}

/**
 * The end card's price, never altered: one line in the largest size that fits (down to `minPx`), else the amount and
 * its unit on two lines ("1,234,567.891 USDC" -> "1,234,567.891" / "USDC"), else nothing (no price rather than a
 * cut one). `font(px)`; the result's px is the size to draw both lines in.
 */
export function fitPrice(g: TextMeasurer, text: string, maxWidth: number, font: (px: number) => string, maxPx: number, minPx: number): { px: number; lines: string[] } | null {
  const one = fitFontSize(g, text, maxWidth, font, maxPx, minPx)
  if (one !== null) return { px: one, lines: [text] }
  const cut = text.lastIndexOf(' ')
  if (cut <= 0) return null
  const amount = text.slice(0, cut)
  const unit = text.slice(cut + 1)
  const px = fitFontSize(g, amount, maxWidth, font, maxPx, minPx)
  if (px === null) return null
  g.font = font(px)
  return g.measureText(unit).width <= maxWidth ? { px, lines: [amount, unit] } : null
}
