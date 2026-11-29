import { useEffect, useRef, useState } from 'react'
import { apiSimQr, apiSimQrStatus } from '../../lib/api'
import type { SimQrResponse } from '../../lib/api'
import { ApiError, friendlyError } from '../../lib/errors'
import { countScan, isNewScan, type QrScanWatch } from './qrScan'

/** Answers another try will not change: the panel stops and says why. */
const FATAL = new Set(['SIM_DISABLED', 'NOT_VIRTUAL', 'NO_UID', 'BAD_HEX', 'BAD_PUBKEY', 'ITEM_MISMATCH', 'BAD_REQUEST', 'COUNTER_EXHAUSTED'])

/** After a failed request (rate limit, network), wait 2 s, 4 s, 8 s ... up to a minute, with +-20 % jitter. */
export const QR_BACKOFF = { firstMs: 2_000, maxMs: 60_000 }
export function qrBackoffMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(QR_BACKOFF.maxMs, QR_BACKOFF.firstMs * 2 ** Math.max(0, failures - 1))
  return Math.round(base * (0.8 + 0.4 * random()))
}

/** The QR on screen, with the local time it arrived (the refresh countdown runs on this clock). */
export interface ShownQr extends SimQrResponse {
  shownAt: number
}

export interface VirtualChipQrState {
  qr: ShownQr | null
  /** Scans seen while the panel was open. */
  scans: number
  /** A problem another try will not fix (the panel stops polling). */
  error: string | null
  /** True while a request failed and the next try waits (rate limit, network). */
  retrying: boolean
  /** True while the tab is hidden: nothing is polled then. */
  paused: boolean
}

interface Opts {
  /** The virtual chip's UID (hex, starts with fe). */
  uid: string
  /** The item the chip must belong to (the API refuses another chip). */
  item?: string
  /** Called once per scan seen (the QR on screen was used: a new one is fetched at once). */
  onScan?: () => void
}

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

/**
 * The tap URL of a virtual chip, refreshed for a QR code: apiSimQr on mount, then apiSimQrStatus every statusPollMs.
 * When the QR was used (`consumed`), or an earlier code of this panel was (lastUsed rose: the buyer opened a code
 * that had been replaced already), it counts a scan and fetches a new one at once; otherwise after refreshMs. Nothing runs while the
 * tab is hidden; on return it checks at once. Failed requests back off exponentially (the API allows 30 QRs and 120
 * status checks a minute per IP). Every timer stops on unmount. Key the caller by uid + item to start over.
 */
export function useVirtualChipQr({ uid, item, onScan }: Opts): VirtualChipQrState {
  const [qr, setQr] = useState<ShownQr | null>(null)
  const [scans, setScans] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [paused, setPaused] = useState(hidden)
  const scanCb = useRef(onScan)
  useEffect(() => {
    scanCb.current = onScan
  })

  useEffect(() => {
    let alive = true
    let timer: number | undefined
    let busy = false
    let failures = 0
    let cur: ShownQr | null = null
    let watch: QrScanWatch = { first: null, seen: null }

    const clear = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = undefined
    }
    const schedule = (ms: number) => {
      clear()
      if (alive && !hidden()) timer = window.setTimeout(() => void step(), Math.max(0, ms))
    }
    const ok = () => {
      failures = 0
      setRetrying(false)
    }

    const step = async () => {
      timer = undefined
      if (!alive || busy || hidden()) return
      busy = true
      try {
        if (cur) {
          const s = await apiSimQrStatus(uid, cur.counter)
          if (!alive) return
          ok()
          if (isNewScan(watch, s)) {
            watch = countScan(watch, s)
            cur = null
            setScans((n) => n + 1)
            scanCb.current?.()
          } else if (s.consumed) {
            // used by a tap already counted: just show a fresh code
            cur = null
          } else {
            const age = Date.now() - cur.shownAt
            if (age < cur.refreshMs) return schedule(Math.min(cur.statusPollMs, cur.refreshMs - age))
          }
        }
        const q = await apiSimQr(uid, item)
        if (!alive) return
        ok()
        cur = { ...q, shownAt: Date.now() }
        if (watch.first === null) watch = { ...watch, first: q.counter }
        setQr(cur)
        setError(null)
        schedule(cur.statusPollMs)
      } catch (e) {
        if (!alive) return
        if (e instanceof ApiError && FATAL.has(e.code)) {
          setError(friendlyError(e))
          return
        }
        failures += 1
        setRetrying(true)
        schedule(qrBackoffMs(failures))
      } finally {
        busy = false
      }
    }

    const onVisibility = () => {
      if (hidden()) {
        clear()
        setPaused(true)
      } else {
        setPaused(false)
        schedule(0)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    schedule(0)
    return () => {
      alive = false
      clear()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [uid, item])

  return { qr, scans, error, retrying, paused }
}

/** Keep the screen on while `active` and the tab is visible (Screen Wake Lock, where the browser has it). */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
    let alive = true
    let sentinel: WakeLockSentinel | null = null
    const acquire = async () => {
      if (hidden() || (sentinel && !sentinel.released)) return
      try {
        const s = await navigator.wakeLock.request('screen')
        if (!alive) return void s.release().catch(() => {})
        sentinel = s
      } catch {
        /* refused (battery saver, no permission): the screen may dim */
      }
    }
    const onVisibility = () => {
      // the browser drops the lock when the tab is hidden: take it again on return
      if (!hidden()) void acquire()
    }
    void acquire()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      void sentinel?.release().catch(() => {})
    }
  }, [active])
}
