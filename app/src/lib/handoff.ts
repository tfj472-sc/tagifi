import { lsSet } from './store'
import { HANDOFF_MS } from './tapPolicy'

// A phone often opens the chip URL by itself (iPhone always; Android when no in-page scan is running), in a new
// tab. The check page publishes that fresh tap here, and an open "tap the chip now" dialog in another tab of
// the same browser picks it up (the API accepts one action after the Check of the same tap).
//
// Any chip link opened in this browser lands here too, including one someone else sent. So a hand-off is used
// without asking only by a dialog bound to one item (Buy, Transfer: the API refuses another item's chip). A dialog
// that accepts any chip (Register) must ask first, or a chip link opened while it waits would register that
// stranger's chip under the issuer.
const KEY = 'halisi:tap-handoff'
/** A published tap is offered to other tabs as long as the API accepts its hand-off action. */
const MAX_AGE_MS = HANDOFF_MS

export interface TapHandoff {
  /** The chip query (picc/cmac or uid/sig). */
  q: string
  /** chip_hash (hex) and tap counter from the check page's verified tap, shown so the user can compare. */
  chipHash?: string
  counter?: number
}

export function publishTap(query: string, tap?: { chipHash: string; counter: number }): void {
  lsSet(KEY, JSON.stringify({ q: query, at: Date.now(), chipHash: tap?.chipHash, counter: tap?.counter }))
}

/** Parse a published hand-off; null when it is malformed or older than HANDOFF_MS. */
export function parseHandoff(raw: string | null, nowMs: number = Date.now()): TapHandoff | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { q?: unknown; at?: unknown; chipHash?: unknown; counter?: unknown }
    if (typeof v.q !== 'string' || typeof v.at !== 'number' || !(nowMs - v.at < MAX_AGE_MS)) return null
    return {
      q: v.q,
      chipHash: typeof v.chipHash === 'string' && /^[0-9a-f]{64}$/.test(v.chipHash) ? v.chipHash : undefined,
      counter: typeof v.counter === 'number' && Number.isSafeInteger(v.counter) ? v.counter : undefined,
    }
  } catch {
    return null
  }
}

/**
 * Whether a tap dialog must ask before it uses a tap handed over from another tab: yes unless the dialog is bound to
 * one item, whose chip the server checks (ITEM_MISMATCH).
 */
export const handoffNeedsConfirm = (dialog: { item?: string }): boolean => !dialog.item

/** Calls `cb` with taps published by other tabs. Returns an unsubscribe function. */
export function onTapHandoff(cb: (tap: TapHandoff) => void): () => void {
  const h = (e: StorageEvent) => {
    if (e.key !== KEY) return
    const t = parseHandoff(e.newValue)
    if (t) cb(t)
  }
  window.addEventListener('storage', h)
  return () => window.removeEventListener('storage', h)
}
