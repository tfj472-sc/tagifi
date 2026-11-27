export const USDC_DECIMALS = 6

export function fmtUsdc(v: bigint | number, digits = 2): string {
  const n = Number(v) / 10 ** USDC_DECIMALS
  return n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: digits })
}

/** "12.5" -> 12_500_000n; throws on bad input */
export function parseUsdc(s: string): bigint {
  const t = s.trim()
  if (!/^\d+(\.\d{0,6})?$/.test(t)) throw new Error('Enter an amount like 12.5 (max 6 decimals)')
  const [i, f = ''] = t.split('.')
  return BigInt(i) * 1_000_000n + BigInt(f.padEnd(6, '0'))
}

export const fmtBps = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`

export const fmtTs = (ts: number) => (ts ? new Date(ts * 1000).toLocaleString() : '-')

export function fmtDuration(secs: number): string {
  const s = Math.max(0, Math.floor(secs))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
}

export const codeToString = (code: number[] | Uint8Array) => String.fromCharCode(...code)
