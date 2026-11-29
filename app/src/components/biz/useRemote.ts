import { useCallback, useEffect, useRef, useState } from 'react'

export interface Remote<T> {
  /** The last answer for this key (kept while a reload runs, so the screen does not flash). */
  data: T | undefined
  error: unknown
  /** True until the first answer (or error) for this key arrives. */
  loading: boolean
  /** True while any load for this key runs (the first one, a reload or a poll). */
  refreshing: boolean
  reload: () => void
}

/**
 * Loads `load()` for `key` (null: nothing to load, e.g. no wallet yet) and again on reload() or every `pollMs` while
 * the tab is visible. The newest key wins: an answer for an older key is dropped. Errors are kept, not thrown.
 */
export function useRemote<T>(key: string | null, load: () => Promise<T>, pollMs?: number): Remote<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: unknown; ready: string | null }>({ key: null, ready: null })
  const [nonce, setNonce] = useState(0)
  const loadRef = useRef(load)
  useEffect(() => {
    loadRef.current = load
  })

  useEffect(() => {
    if (key === null) return
    let alive = true
    const tag = `${key}#${nonce}`
    loadRef.current().then(
      (data) => alive && setState({ key, data, error: undefined, ready: tag }),
      (error: unknown) => alive && setState((s) => ({ key, data: s.key === key ? s.data : undefined, error, ready: tag })),
    )
    return () => {
      alive = false
    }
  }, [key, nonce])

  useEffect(() => {
    if (key === null || !pollMs) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setNonce((n) => n + 1)
    }, pollMs)
    return () => window.clearInterval(id)
  }, [key, pollMs])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  const mine = state.key === key
  return {
    data: mine ? state.data : undefined,
    error: mine ? state.error : undefined,
    loading: key !== null && !mine,
    refreshing: key !== null && state.ready !== `${key}#${nonce}`,
    reload,
  }
}
