import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useAnchorWallet, useConnection } from '@solana/wallet-adapter-react'
import { DataContext } from '../hooks/useData'
import type { DataState } from '../hooks/useData'
import { makeProgram } from '../lib/program'
import { configPda } from '../lib/pdas'
import { toConfig, toIssuer, toItem, toRecord, toSale } from '../lib/model'
import type { ConfigView, IssuerView, ItemView, RecordView, SaleView } from '../lib/model'

// The public devnet RPC rate-limits per IP and web3.js retries every 429 itself, so polls must never
// overlap: one poll at a time, slower while failing, and none while the tab is hidden.
const POLL_MS = 10_000
const MAX_BACKOFF_MS = 60_000

export function DataProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection()
  const wallet = useAnchorWallet()
  const program = useMemo(() => makeProgram(connection, wallet), [connection, wallet])
  const [config, setConfig] = useState<ConfigView | null>(null)
  const [items, setItems] = useState<ItemView[]>([])
  const [issuers, setIssuers] = useState<IssuerView[]>([])
  const [records, setRecords] = useState<RecordView[]>([])
  const [sales, setSales] = useState<SaleView[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let alive = true
    let running = false
    let timer: number | undefined
    let delay = POLL_MS
    const load = async () => {
      try {
        const [c, it, is, rc, sl] = await Promise.all([
          program.account.config.fetchNullable(configPda()),
          program.account.item.all(),
          program.account.issuer.all(),
          program.account.transferRecord.all(),
          program.account.sale.all(),
        ])
        if (!alive) return
        setConfig(c ? toConfig(c) : null)
        setItems(it.map((x) => toItem(x.publicKey, x.account)).sort((a, b) => b.registeredTs - a.registeredTs))
        setIssuers(is.map((x) => toIssuer(x.publicKey, x.account)))
        setRecords(rc.map((x) => toRecord(x.publicKey, x.account)).sort((a, b) => b.ts - a.ts || b.index - a.index))
        setSales(sl.map((x) => toSale(x.publicKey, x.account)))
        setError(null)
        setLoaded(true)
        delay = POLL_MS
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
        delay = Math.min(delay * 2, MAX_BACKOFF_MS)
      }
    }
    // Self-scheduling loop: the next poll is armed only after the current one settles.
    const loop = async () => {
      window.clearTimeout(timer)
      if (!alive || running) return
      if (document.visibilityState !== 'hidden') {
        running = true
        await load()
        running = false
      }
      if (alive) timer = window.setTimeout(() => void loop(), delay)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void loop()
    }
    void loop()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      alive = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [program, tick])

  const value: DataState = { program, config, items, issuers, records, sales, loaded, error, refresh }
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}
