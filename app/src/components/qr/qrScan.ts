/**
 * Telling a scan from the virtual chip's qr-status answers (useVirtualChipQr). The panel polls the status of the code
 * on screen, but a buyer may open a code that was already replaced (the camera read it before the 20 s refresh, the
 * banner was tapped after): that scan shows only as lastUsed rising. Pure, so it is unit-tested.
 */

export interface QrScanWatch {
  /** Counter of the first code this panel showed: a lastUsed at or above it is a scan of one of its codes. */
  first: number | null
  /** The highest lastUsed already counted as a scan. */
  seen: number | null
}

export interface QrStatusLike {
  counter: number
  consumed: boolean
  lastUsed: number | null
}

/** The newest tap counter `s` says was used: at least the code on screen when it is consumed. */
const usedOf = (s: QrStatusLike): number | null => (s.consumed ? Math.max(s.counter, s.lastUsed ?? s.counter) : s.lastUsed)

/** Whether `s` reports a scan not counted yet: the code on screen was used, or an earlier code of this panel was. */
export function isNewScan(w: QrScanWatch, s: QrStatusLike): boolean {
  const used = usedOf(s)
  if (used === null || (w.seen !== null && used <= w.seen)) return false
  return s.consumed || (w.first !== null && used >= w.first)
}

/** The watch after counting the scan `s` reported. */
export function countScan(w: QrScanWatch, s: QrStatusLike): QrScanWatch {
  const used = usedOf(s) ?? s.counter
  return { ...w, seen: w.seen === null ? used : Math.max(w.seen, used) }
}
