import { useState } from 'react'
import { apiTap } from '../lib/api'
import type { TapResult } from '../lib/api'
import { friendlyError, isSpentTapError } from '../lib/errors'
import { CHECK_TAP_USABLE_MS, isFreshTap } from '../lib/tapPolicy'
import { useNotify } from './useNotify'

type Then = (t: TapResult) => void

interface Opts {
  /** The buyer's wallet (base58); the Buy tap is issued for it. */
  wallet: string | undefined
  /** The item PDA (base58) the chip must belong to. */
  item: string
  /** The Check tap that opened the page (#/t): its URL is turned into the Buy tap once, so the buyer need not tap again. */
  checkTap?: { query: string; at: number }
}

/**
 * The buyer's Buy tap (proof the item is in front of them). `withTap(then)` runs `then` with a fresh Buy tap: the one
 * already held, else the Check tap that opened the page (converted through the API once), else it opens the tap
 * dialog and runs `then` when the tap arrives. `dialog` is spread onto the <TapDialog>.
 */
export function useBuyerTap({ wallet, item, checkTap }: Opts) {
  const notify = useNotify()
  const [tap, setTap] = useState<TapResult | null>(null)
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState<string | undefined>()
  const [afterTap, setAfterTap] = useState<null | Then>(null)
  const [checkUsed, setCheckUsed] = useState(false)
  const [converting, setConverting] = useState(false)

  /** Open the tap dialog; `then` (if any) runs with the tap it returns. */
  const needTap = (then: Then | null, h?: string) => {
    setHint(h)
    setAfterTap(() => then)
    setOpen(true)
  }

  /** Whether the Check tap that opened the page can still become the Buy tap (render-time: pass the ticking clock). */
  const checkUsableAt = (nowMs: number): boolean => !!checkTap && !checkUsed && nowMs - checkTap.at < CHECK_TAP_USABLE_MS

  const withTap = async (then: Then) => {
    if (tap && isFreshTap(tap)) return then(tap)
    if (checkTap && checkUsableAt(Date.now())) {
      setCheckUsed(true)
      setConverting(true)
      try {
        const t = await apiTap({ url: checkTap.query, action: 'Buy', actor: wallet, item })
        setTap(t)
        return then(t)
      } catch (e) {
        // that tap is spent (maybe by another tab); a new tap still works
        if (!isSpentTapError(e)) return void notify(friendlyError(e), 'error')
        return needTap(then, 'The tap from this page was already used. Hold your phone to the chip once more.')
      } finally {
        setConverting(false)
      }
    }
    needTap(then)
  }

  const dialog = {
    open,
    hint,
    onClose: () => setOpen(false),
    onTap: (t: TapResult) => {
      setTap(t)
      afterTap?.(t)
    },
  }

  return { tap, converting, checkUsableAt, needTap, withTap, dialog }
}
