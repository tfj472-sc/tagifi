import { fmtKes, fmtUsdc, usdcDecimal } from './format'

type Prices = { priceUsdc: bigint; priceKes: bigint }

/** ["KES 15,000", "120 USDC"]: M-Pesa first, the price most buyers in Kenya pay with. */
export const priceLabels = (s: Prices): string[] => {
  const out: string[] = []
  if (s.priceKes > 0n) out.push(fmtKes(s.priceKes))
  if (s.priceUsdc > 0n) out.push(`${fmtUsdc(s.priceUsdc)} USDC`)
  return out
}

export const priceText = (s: Prices): string => priceLabels(s).join(' or ')

/** 120_500_000n -> "120.5" (for a price input; no grouping separators). */
export const usdcInput = (v: bigint): string => (v > 0n ? usdcDecimal(v) : '')

export const kesInput = (v: bigint): string => (v > 0n ? v.toString() : '')

/** "phone" -> "Phone" (only the first letter: categories are free text, e.g. "iPhone accessories" stays as typed after it). */
export const catLabel = (category: string): string => {
  const t = category.trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t
}
