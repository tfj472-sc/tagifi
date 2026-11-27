import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useAnchorWallet, useConnection } from '@solana/wallet-adapter-react'
import { DataContext } from '../hooks/useData'
import type { DataState } from '../hooks/useData'
import { makeProgram } from '../lib/program'
import { toCampaign, toClaim, toOutlet } from '../lib/model'
import type { CampaignView, ClaimView, OutletView } from '../lib/model'
import { lsGet, lsSet } from '../lib/store'

const POLL_MS = 5_000

export function DataProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection()
  const wallet = useAnchorWallet()
  const program = useMemo(() => makeProgram(connection, wallet), [connection, wallet])
  const [campaigns, setCampaigns] = useState<CampaignView[]>([])
  const [outlets, setOutlets] = useState<OutletView[]>([])
  const [claims, setClaims] = useState<ClaimView[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedKey, setSelectedKeyState] = useState<string | null>(() => lsGet('cp.campaign'))

  const [tick, setTick] = useState(0)
  const refresh = useCallback(async () => setTick((t) => t + 1), [])

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [c, o, cl] = await Promise.all([program.account.campaign.all(), program.account.outlet.all(), program.account.claim.all()])
        if (!alive) return
        setCampaigns(c.map((x) => toCampaign(x.publicKey, x.account)).sort((a, b) => Number(b.campaignId - a.campaignId)))
        setOutlets(o.map((x) => toOutlet(x.publicKey, x.account)))
        setClaims(cl.map((x) => toClaim(x.publicKey, x.account)).sort((a, b) => a.period - b.period))
        setError(null)
        setLoaded(true)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    const id = setInterval(() => void load(), POLL_MS)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [program, tick])

  const setSelectedKey = useCallback((k: string) => {
    setSelectedKeyState(k)
    lsSet('cp.campaign', k)
  }, [])

  const selected = useMemo(
    () => campaigns.find((c) => c.address.toBase58() === selectedKey) ?? campaigns[0] ?? null,
    [campaigns, selectedKey],
  )

  const value: DataState = {
    program,
    campaigns,
    outlets,
    claims,
    loaded,
    loading: !loaded && !error,
    error,
    refresh,
    selectedKey: selected?.address.toBase58() ?? null,
    setSelectedKey,
    selected,
  }
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}
