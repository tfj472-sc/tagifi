import { useSyncExternalStore } from 'react'
import { saleOpen, saleSecondsLeft, type SaleTimingArg } from './sale'

// One shared 1-second ticker for every countdown on the page (a grid of 30 cards needs one timer, not 30).
// Ticks are aligned to wall-clock second boundaries so all countdowns flip together.
const subs = new Set<() => void>()
let timer: number | undefined

const arm = () => {
  timer = window.setTimeout(() => {
    subs.forEach((f) => f())
    arm()
  }, 1000 - (Date.now() % 1000) + 5)
}

function subscribe(cb: () => void): () => void {
  subs.add(cb)
  if (timer === undefined) arm()
  return () => {
    subs.delete(cb)
    if (!subs.size && timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }
  }
}

const nowSec = () => Math.floor(Date.now() / 1000)

/** Current unix time in whole seconds; re-renders the caller once per second. */
export function useNowSec(): number {
  return useSyncExternalStore(subscribe, nowSec, nowSec)
}

/** 461 -> "07:41"; an hour or more (a delivery window) -> "23:59:59" */
export function fmtClock(secs: number): string {
  const s = Math.max(0, Math.floor(secs))
  const two = (n: number) => String(n).padStart(2, '0')
  if (s >= 3600) return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
  return `${two(Math.floor(s / 60))}:${two(s % 60)}`
}

/**
 * Live state of a listing's tap-to-pay window (lib/sale.ts): pass the listing ({ createdTs, windowSecs }) for its own
 * window, or a bare created_ts for the in-person window.
 */
export function useSaleClock(sale: SaleTimingArg): { open: boolean; left: number; now: number } {
  const now = useNowSec()
  return { open: saleOpen(sale, now * 1000), left: saleSecondsLeft(sale, now * 1000), now }
}
