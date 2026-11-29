import { useCallback, useEffect, useRef, useState } from 'react'
import { useSession } from '../auth/session'
import { apiOrderGet, apiOrderList } from '../lib/api'
import type { OrderView } from '../lib/api'
import { friendlyError } from '../lib/errors'

/**
 * The signed-in user's orders (buyer and / or seller side), read once when the session is ready and again on
 * `reload()`. Empty while logged out.
 */
export function useMyOrders(as?: 'buyer' | 'seller') {
  const { authenticated, userId, account } = useSession()
  const [state, setState] = useState<{ key: string; orders: OrderView[]; error: string | null } | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  const key = `${userId}:${account?.wallet ?? '-'}:${as ?? 'all'}:${tick}`
  const ready = authenticated && !!userId && account !== undefined

  useEffect(() => {
    if (!ready) return
    let alive = true
    apiOrderList(as).then(
      (orders) => alive && setState({ key, orders, error: null }),
      (e) => alive && setState({ key, orders: [], error: friendlyError(e) }),
    )
    return () => {
      alive = false
    }
  }, [ready, as, key])

  const current = ready && state?.key === key ? state : null
  return { orders: ready ? state?.orders ?? [] : [], loading: ready && !current, error: current?.error ?? null, reload }
}

/**
 * One order, polled every `everyMs` while the tab is visible (the server pulls the courier's, M-Pesa's and the chain's
 * state on each read). `set` takes an order an action returned, so the page updates at once.
 */
export function useOrder(id: string, everyMs = 4000) {
  const { authenticated, ready } = useSession()
  const [state, setState] = useState<{ id: string; order: OrderView | null; error: string | null } | null>(null)
  const running = useRef(false)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    if (!authenticated || !id) return
    let alive = true
    const load = async () => {
      if (running.current || document.visibilityState === 'hidden') return
      running.current = true
      try {
        const order = await apiOrderGet(id)
        if (alive) setState({ id, order, error: null })
      } catch (e) {
        if (alive) setState((s) => ({ id, order: s?.id === id ? s.order : null, error: friendlyError(e) }))
      } finally {
        running.current = false
      }
    }
    void load()
    const t = window.setInterval(() => void load(), everyMs)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [authenticated, id, everyMs, tick])

  const set = useCallback((order: OrderView) => setState({ id: order.id, order, error: null }), [])
  const cur = state?.id === id ? state : null
  return { order: cur?.order ?? null, error: cur?.error ?? null, loading: ready && authenticated && !cur, set, reload }
}
