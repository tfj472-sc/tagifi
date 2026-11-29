export const USDC_DECIMALS = 6

/**
 * Base units -> "1,249.994999": the exact amount, never rounded, so the price on a card or a "Pay" button is the
 * amount the transaction moves (sellers can list with up to 6 decimals). Trailing zeros are dropped ("120.5", "200").
 */
export function fmtUsdc(v: bigint | number, locale?: string): string {
  const units = typeof v === 'bigint' ? v : BigInt(Math.trunc(v))
  // a decimal string is formatted exactly (Intl.NumberFormat v3); grouping and the decimal sign follow the locale
  return new Intl.NumberFormat(locale, { maximumFractionDigits: USDC_DECIMALS }).format(usdcDecimal(units) as unknown as number)
}

const USDC_SCALE = 10n ** BigInt(USDC_DECIMALS)

/** Base units -> the exact decimal string, no grouping: 120_500_000n -> "120.5", 1n -> "0.000001", -5n -> "-0.000005". */
export function usdcDecimal(units: bigint): string {
  const neg = units < 0n
  const abs = neg ? -units : units
  const frac = (abs % USDC_SCALE).toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '')
  return `${neg ? '-' : ''}${abs / USDC_SCALE}${frac ? `.${frac}` : ''}`
}

/** "12.5" -> 12_500_000n; throws on bad input */
export function parseUsdc(s: string): bigint {
  const t = s.trim()
  if (!/^\d+(\.\d{0,6})?$/.test(t)) throw new Error('Enter an amount like 12.5 (max 6 decimals)')
  const [i, f = ''] = t.split('.')
  return BigInt(i) * USDC_SCALE + BigInt(f.padEnd(USDC_DECIMALS, '0'))
}

export const fmtKes = (v: bigint | number) => `KES ${Number(v).toLocaleString()}`

/** Lamports -> SOL with at most 4 decimals: 5_516_640 -> "0.0055", 0 -> "0". */
export const fmtSol = (lamports: number, locale?: string) => (lamports / 1_000_000_000).toLocaleString(locale, { maximumFractionDigits: 4 })

/** "BVyx…XCUq": an address (or any long id) shortened for UI text. */
export const shorten = (s: string, n = 4) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s)

export const fmtTs = (ts: number) => (ts ? new Date(ts * 1000).toLocaleString() : '-')
export const fmtDate = (ts: number) => (ts ? new Date(ts * 1000).toLocaleDateString() : '-')

export const toHex = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
export const isZero = (b: ArrayLike<number>) => Array.from(b).every((x) => x === 0)

/**
 * A duration in the words the UI uses: 600 -> { long: '10 minutes', short: '10 min', adj: '10-minute' }, 86400 ->
 * { long: '24 hours', short: '24 h', adj: '24-hour' }. Whole hours when it is a multiple of 3600, else whole minutes
 * when it is a multiple of 60, else seconds (app/api/_lib/sale-window.ts windowAdj follows the same rule). UI text takes
 * these from the constants (lib/sale.ts, lib/tapPolicy.ts) instead of spelling the numbers out.
 */
export function durationLabels(secs: number): { long: string; short: string; adj: string } {
  if (secs > 0 && secs % 3600 === 0) {
    const h = secs / 3600
    return { long: `${h} hour${h === 1 ? '' : 's'}`, short: `${h} h`, adj: `${h}-hour` }
  }
  if (secs > 0 && secs % 60 === 0) {
    const m = secs / 60
    return { long: `${m} minute${m === 1 ? '' : 's'}`, short: `${m} min`, adj: `${m}-minute` }
  }
  return { long: `${secs} second${secs === 1 ? '' : 's'}`, short: `${secs} s`, adj: `${secs}-second` }
}
