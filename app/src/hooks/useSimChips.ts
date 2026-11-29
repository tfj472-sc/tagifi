import { useCallback, useEffect, useState } from 'react'
import { apiSimList, apiSimMint } from '../lib/api'
import type { VirtualChip } from '../lib/api'
import { ApiError } from '../lib/errors'
import { lsGet, lsSet } from '../lib/store'

// The server's chip list lives in its store, which is per instance on serverless without Upstash; keep the
// chips this browser has seen too (taps work for any virtual UID, the server continues the counter).
const LS_KEY = 'halisi:sim-chips'
const cached = (): VirtualChip[] => {
  try {
    const v = JSON.parse(lsGet(LS_KEY) ?? '[]') as VirtualChip[]
    return Array.isArray(v) ? v.filter((c) => typeof c?.uid === 'string') : []
  } catch {
    return []
  }
}
// The UIDs of the chips minted in this browser (the picker's default: lib/simChips.ts), newest last.
const MINE_KEY = 'halisi:sim-mine'
const minted = (): string[] => {
  try {
    const v = JSON.parse(lsGet(MINE_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string') : []
  } catch {
    return []
  }
}
const merge = (a: VirtualChip[], b: VirtualChip[]) => {
  const m = new Map<string, VirtualChip>()
  for (const c of [...a, ...b]) m.set(c.uid, c)
  return [...m.values()].sort((x, y) => x.createdAt - y.createdAt).slice(-50)
}

export function useSimChips() {
  const [chips, setChips] = useState<VirtualChip[]>(cached)
  const [mine, setMine] = useState<string[]>(minted)
  const [enabled, setEnabled] = useState(true)
  const [loading, setLoading] = useState(true)

  const reload = useCallback(async () => {
    try {
      const all = merge(cached(), await apiSimList())
      lsSet(LS_KEY, JSON.stringify(all))
      setChips(all)
      setEnabled(true)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SIM_DISABLED') setEnabled(false)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload()
  }, [reload])

  const mint = useCallback(
    async (label: string) => {
      const c = await apiSimMint(label)
      lsSet(LS_KEY, JSON.stringify(merge(cached(), [c])))
      const ids = [...minted().filter((u) => u !== c.uid), c.uid].slice(-50)
      lsSet(MINE_KEY, JSON.stringify(ids))
      setMine(ids)
      await reload()
      return c
    },
    [reload],
  )
  return { chips, mine, enabled, loading, reload, mint }
}
