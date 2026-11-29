import { useEffect, useState } from 'react'

export const ROUTES = [
  'scan',
  'sell',
  'shop',
  'item',
  'items',
  'issuer',
  'sim',
  'ledger',
  't',
  'buy',
  'account',
  'orders',
  'order',
  'courier',
  'biz',
  'admin',
  'short',
  'u',
] as const
export type Route = (typeof ROUTES)[number]

/** Where an empty or unknown hash lands: scanning a chip to buy in person. */
export const DEFAULT_ROUTE: Route = 'scan'

export interface RouteState {
  route: Route
  params: URLSearchParams
}

const read = (): RouteState => {
  const h = window.location.hash.replace(/^#\/?/, '')
  const [path, ...rest] = h.split('?')
  const route = (ROUTES as readonly string[]).includes(path) ? (path as Route) : DEFAULT_ROUTE
  return { route, params: new URLSearchParams(rest.join('?')) }
}

/** The hash link of a route, for real <a href> links (open in a new tab, long-press to copy). */
export const hrefTo = (route: Route, query?: string) => `#/${route}${query ? `?${query}` : ''}`

/** Link to an item's page. */
export const itemHref = (item: string) => hrefTo('item', `a=${encodeURIComponent(item)}`)

/** Link to an item's 3D scan (the item page, with the capture open). */
export const scan3dHref = (item: string) => hrefTo('item', `a=${encodeURIComponent(item)}&scan3d=1`)

/** Link to an item's promo video maker (#/short: a 15 s vertical video made in the browser, GENUINE items only). */
export const shortHref = (item: string) => hrefTo('short', `a=${encodeURIComponent(item)}`)

/** Link to a wallet's public profile (#/u?w=<base58>): a seller's shop, listings and owned items, from the chain. */
export const profileHref = (wallet: string) => hrefTo('u', `w=${encodeURIComponent(wallet)}`)

/** Link to the Sell page for one item (its pending sale when it is listed). */
export const sellHref = (item: string) => hrefTo('sell', `item=${encodeURIComponent(item)}`)

/** Link to an order's page. */
export const orderHref = (id: string) => hrefTo('order', `id=${encodeURIComponent(id)}`)

export const go = (route: Route, query?: string) => {
  window.location.hash = hrefTo(route, query)
}

/** Go to a hash path taken from a `next=` parameter ("item?a=..."), if it names a known route; else to `fallback`. */
export function goNext(next: string | null | undefined, fallback: Route = DEFAULT_ROUTE): void {
  const [path, ...rest] = (next ?? '').replace(/^#?\/?/, '').split('?')
  if ((ROUTES as readonly string[]).includes(path) && path !== 't') go(path as Route, rest.join('?') || undefined)
  else go(fallback)
}

export function useRoute(): RouteState & { key: string } {
  const [raw, setRaw] = useState(() => window.location.hash)
  useEffect(() => {
    const on = () => setRaw(window.location.hash)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const state = read()
  return { ...state, key: raw }
}
