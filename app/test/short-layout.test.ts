// The short video's text layout (app/src/lib/short/layout.ts), with a fake measurer whose glyphs are half the font
// size wide: names without spaces wrap instead of being cut on line 1; a fact or a price is never cut while a smaller
// size or a second line can show it whole.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fitFontSize, fitPrice, wrapText, type TextMeasurer } from '../src/lib/short/layout'

/** A context whose text is (code points x px/2) wide, px read from g.font ("600 54px ..."). */
const fake = (font = '400 40px serif'): TextMeasurer => {
  const g: TextMeasurer = {
    font,
    measureText: (s: string) => ({ width: Array.from(s).length * (Number(/(\d+)px/.exec(g.font)?.[1] ?? 40) / 2) }),
  }
  return g
}
const width = (g: TextMeasurer, s: string) => g.measureText(s).width

test('wrapText: a word longer than the line breaks by code points (after a hyphen where near), not cut on line 1', () => {
  const g = fake('600 54px serif') // 27 px a glyph: 21 fit in 580 px
  const model = 'Hublot-Classic-Fusion-Chronograph-45mm-X'
  const lines = wrapText(g, model, 580, 2)
  assert.equal(lines.length, 2)
  assert.equal(lines.join(''), model, 'nothing lost')
  for (const l of lines) assert.ok(width(g, l) <= 580 && !l.includes('…'), l)
  // a hyphen near the end of the piece is where it breaks, when the rest still fits
  assert.deepEqual(wrapText(g, 'Classic-Fusion-Chronograph-45mm', 580, 2), ['Classic-Fusion-', 'Chronograph-45mm'])
  // Japanese: no spaces at all, emoji and kana stay whole
  const jp = 'ロレックス・デイトナ・ステンレス'
  assert.deepEqual(wrapText(fake('600 80px serif'), jp, 580, 2), ['ロレックス・デイトナ・', 'ステンレス'])
  const mac = 'MacBookPro14inchM3MaxSpaceBlack2024'
  assert.deepEqual(wrapText(g, mac, 580, 2), [mac.slice(0, 21), mac.slice(21)])
  // ordinary words still wrap at spaces
  assert.deepEqual(wrapText(g, 'Samsung Galaxy S24 Ultra 512GB Titanium', 580, 2), ['Samsung Galaxy S24', 'Ultra 512GB Titanium'])
  // what still does not fit ends with an ellipsis on the last line only
  const over = wrapText(g, 'x'.repeat(60), 580, 2)
  assert.equal(over.length, 2)
  assert.ok(over[1].endsWith('…') && !over[0].endsWith('…'))
  assert.ok(width(g, over[1]) <= 580)
  assert.deepEqual(wrapText(g, '', 580, 2), [])
  assert.deepEqual(wrapText(g, 'Desk lamp', 580, 1), ['Desk lamp'])
  // emoji are never split in half
  const bikes = wrapText(g, '🚲'.repeat(30), 580, 2)
  for (const l of bikes) assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(l), 'no lone surrogate')
})

test('fitFontSize: the largest size that fits; the full issuer line shows (32 characters, the chain maximum)', () => {
  const g = fake()
  const line = 'Registered by Nairobi Gold & Diamond Jewellers' // 46 characters
  const px = fitFontSize(g, line, 580, (p) => `400 ${p}px serif`, 34, 24)
  assert.ok(px !== null && px < 34 && px >= 24, String(px))
  assert.ok(width(g, line) <= 580, 'g.font is left at the size found')
  assert.equal(fitFontSize(g, 'Owner #2', 580, (p) => `400 ${p}px serif`, 34, 24), 34)
  assert.equal(fitFontSize(g, 'x'.repeat(200), 580, (p) => `400 ${p}px serif`, 34, 24), null)
})

test('fitPrice: never an ellipsis or a dropped digit; smaller, or the amount over its unit, or no price at all', () => {
  const g = fake()
  const font = (p: number) => `600 ${p}px serif`
  for (const price of ['25 USDC', '2,500.75 USDC', '12,345.5 USDC', '99,999.99 USDC', '125,000 USDC', '1,234.567891 USDC']) {
    const fit = fitPrice(g, price, 580, font, 96, 48)
    assert.ok(fit, price)
    assert.equal(fit.lines.join(' '), price, 'the exact figure and its unit')
    g.font = font(fit.px)
    for (const l of fit.lines) assert.ok(width(g, l) <= 580 && !l.includes('…'), l)
  }
  assert.deepEqual(fitPrice(g, '25 USDC', 580, font, 96, 48), { px: 96, lines: ['25 USDC'] })
  // the largest u64 amount: on two lines
  const huge = fitPrice(g, '18,446,744,073,709.551615 USDC', 580, font, 96, 40)
  assert.deepEqual(huge?.lines, ['18,446,744,073,709.551615', 'USDC'])
  // beyond what can be shown whole: no price rather than a cut one
  assert.equal(fitPrice(g, `${'9'.repeat(60)} USDC`, 580, font, 96, 48), null)
})
