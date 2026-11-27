import { useCallback, useEffect, useState } from 'react'
import { getHealth } from '../lib/verifier'
import type { Health } from '../lib/verifier'

export function useHealth() {
  const [state, setState] = useState<{ health: Health | null; error: string | null; done: boolean }>({ health: null, error: null, done: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    getHealth().then(
      (health) => alive && setState({ health, error: null, done: true }),
      (e) => alive && setState({ health: null, error: e instanceof Error ? e.message : String(e), done: true }),
    )
    return () => {
      alive = false
    }
  }, [tick])
  const refresh = useCallback(() => setTick((t) => t + 1), [])
  return { health: state.health, error: state.error, loading: !state.done, refresh }
}
