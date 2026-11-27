import { createContext, useContext } from 'react'
import type { CampaignView, ClaimView, OutletView } from '../lib/model'
import type { CoolerProgram } from '../lib/program'

export interface DataState {
  program: CoolerProgram // wallet-backed when connected, read-only otherwise
  campaigns: CampaignView[]
  outlets: OutletView[]
  claims: ClaimView[]
  loaded: boolean
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  selectedKey: string | null
  setSelectedKey: (k: string) => void
  selected: CampaignView | null
}

export const DataContext = createContext<DataState | null>(null)

export function useData(): DataState {
  const v = useContext(DataContext)
  if (!v) throw new Error('DataProvider missing')
  return v
}
