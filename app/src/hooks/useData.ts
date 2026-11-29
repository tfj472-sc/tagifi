import { createContext, useContext } from 'react'
import type { ConfigView, IssuerView, ItemView, RecordView, SaleView } from '../lib/model'
import type { HalisiProgram } from '../lib/program'

export interface DataState {
  program: HalisiProgram
  config: ConfigView | null
  items: ItemView[]
  issuers: IssuerView[]
  records: RecordView[]
  sales: SaleView[]
  loaded: boolean
  error: string | null
  refresh: () => void
}

export const DataContext = createContext<DataState | null>(null)

export function useData(): DataState {
  const v = useContext(DataContext)
  if (!v) throw new Error('DataProvider missing')
  return v
}
