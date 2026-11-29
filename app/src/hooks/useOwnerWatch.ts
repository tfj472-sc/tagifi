import { useEffect, useRef } from 'react'
import { PublicKey } from '@solana/web3.js'
import { useData } from './useData'

/**
 * While `active`, read one item every 3 s (one getAccountInfo, not the whole poll of DataProvider) and call
 * `onChange(newOwner)` as soon as its owner is no longer `owner`: the seller's pending screen sees the sale at once.
 * The shared chain data is refreshed then too. Paused while the tab is hidden.
 */
export function useOwnerWatch(item: string, owner: string, active: boolean, onChange: (newOwner: string) => void) {
  const { program, refresh } = useData()
  const cb = useRef(onChange)
  useEffect(() => {
    cb.current = onChange
  })
  useEffect(() => {
    if (!active) return
    let alive = true
    let running = false
    const key = new PublicKey(item)
    const tick = async () => {
      if (running || document.visibilityState === 'hidden') return
      running = true
      try {
        const it = await program.account.item.fetch(key, 'confirmed')
        if (alive && it.owner.toBase58() !== owner) {
          cb.current(it.owner.toBase58())
          refresh()
        }
      } catch {
        /* keep watching */
      } finally {
        running = false
      }
    }
    const t = window.setInterval(() => void tick(), 3000)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [program, item, owner, active, refresh])
}
