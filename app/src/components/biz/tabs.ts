/** The business dashboard's tabs, in order; the hash keeps the open one (#/biz?tab=chips). */
export const BIZ_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'chips', label: 'Chips' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'sales', label: 'Sales' },
  { id: 'deliveries', label: 'Deliveries' },
  { id: 'alerts', label: 'Alerts' },
] as const

export type BizTab = (typeof BIZ_TABS)[number]['id']

export const isBizTab = (s: string | null | undefined): s is BizTab => BIZ_TABS.some((t) => t.id === s)

/**
 * Put the open tab (and its sub-view) in the address without a hashchange, so the page keeps its state (a batch queue
 * in progress survives a tab switch) and a reload or a shared link opens the same tab.
 */
export function writeTabToHash(route: string, tab: string, sub?: string): void {
  const q = new URLSearchParams()
  q.set('tab', tab)
  if (sub) q.set('view', sub)
  const next = `#/${route}?${q.toString()}`
  if (window.location.hash !== next) window.history.replaceState(window.history.state, '', next)
}

export type InventoryFilter = 'all' | 'stock' | 'sale' | 'sold' | 'stolen'
export const INVENTORY_FILTERS: readonly { id: InventoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'stock', label: 'In stock' },
  { id: 'sale', label: 'For sale' },
  { id: 'sold', label: 'Sold' },
  { id: 'stolen', label: 'Stolen' },
]
export const isInventoryFilter = (s: string | null | undefined): s is InventoryFilter => INVENTORY_FILTERS.some((f) => f.id === s)
