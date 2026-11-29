import type { Route } from './hooks/useRoute'

export interface NavTab {
  route: Route
  label: string
}

/** The one-to-one sale first: scan to buy in person (the landing page), then sell; the marketplace is for finding items. */
export const TABS: readonly NavTab[] = [
  { route: 'scan', label: 'Scan' },
  { route: 'sell', label: 'Sell' },
  { route: 'shop', label: 'Marketplace' },
  { route: 'items', label: 'My items' },
  { route: 'issuer', label: 'Issuer' },
  { route: 'sim', label: 'Simulator' },
]
/** Shown to accounts with the business role (everyone else reaches #/biz from the account menu). */
export const BIZ_TAB: NavTab = { route: 'biz', label: 'Business' }
/**
 * The list of every item and transfer, for the TagiFi admin only (Config.admin on chain). Everyone else sees an item's
 * history on its own page (the chip tap, the Marketplace, My items).
 */
export const LEDGER_TAB: NavTab = { route: 'ledger', label: 'Ledger' }

/** The tabs a visitor sees: the business tab for business accounts, the ledger for the admin wallet. */
export function visibleTabs({ business, admin }: { business: boolean; admin: boolean }): NavTab[] {
  return [...TABS, ...(business ? [BIZ_TAB] : []), ...(admin ? [LEDGER_TAB] : [])]
}

/** Which tab lights up for a route that has no tab of its own. */
export const tabOf = (route: Route, tabs: readonly { route: Route }[]): Route | false => {
  if (tabs.some((t) => t.route === route)) return route
  if (route === 't') return 'scan'
  if (route === 'item' || route === 'short' || route === 'buy' || route === 'order' || route === 'orders' || route === 'u') return 'shop'
  return false
}
