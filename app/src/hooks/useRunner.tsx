import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { TxLink } from '../components/AddrLink'
import { errorNotice, errorSeverity } from '../components/errorNotice'
import { useNotify } from './useNotify'

/** Runs an async action with a busy key, success toast and friendly error toast. */
export function useRunner() {
  const notify = useNotify()
  const [busy, setBusy] = useState<string | null>(null)
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, success?: ReactNode): Promise<T | undefined> => {
      setBusy(key)
      try {
        const r = await fn()
        if (success) notify(success, 'success')
        return r
      } catch (e) {
        console.error(e)
        notify(errorNotice(e), errorSeverity(e))
        return undefined
      } finally {
        setBusy(null)
      }
    },
    [notify],
  )
  /** Like run, for a function that returns a transaction signature: toasts "Done" with an explorer link. */
  const tx = useCallback(
    async (key: string, fn: () => Promise<string>, label = 'Done.') => {
      const sig = await run(key, fn)
      if (sig) notify(<>{label} <TxLink signature={sig} /></>, 'success')
      return sig
    },
    [run, notify],
  )
  return { busy, run, tx }
}
