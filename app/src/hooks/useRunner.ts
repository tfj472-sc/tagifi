import { useCallback, useState } from 'react'
import { friendlyError } from '../lib/errors'
import { useNotify } from './useNotify'

/** Runs an async action with a busy key, success toast and friendly error toast. */
export function useRunner() {
  const notify = useNotify()
  const [busy, setBusy] = useState<string | null>(null)
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(key)
      try {
        const r = await fn()
        if (success) notify(success, 'success')
        return r
      } catch (e) {
        console.error(e)
        notify(friendlyError(e), 'error')
        return undefined
      } finally {
        setBusy(null)
      }
    },
    [notify],
  )
  return { busy, run }
}
