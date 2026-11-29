import type { PublicKey } from '@solana/web3.js'
import { shorten } from './format'
import type { IssuerView, ItemView, RecordView, SaleView } from './model'
import { issuerOf, listedItems } from './selectors'

/**
 * A wallet's public profile (#/u?w=<wallet>), from the polled chain data only (DataProvider): no database, no API.
 * Pure, so the page and the tests count the same way.
 */

/** The TransferRecord kinds that are a sale (the others are the issuer's registration and a gift). */
export const SALE_KINDS: readonly RecordView['kind'][] = ['SaleUsdc', 'SaleMpesa']

export interface SellerStats {
  /** Listings by this seller (Sale accounts whose item is known and not reported stolen, as on the Marketplace). */
  listings: number
  /** Items this wallet owns now, listed or not. */
  owned: number
  /** Sales this wallet made: TransferRecords from it of a sale kind. */
  sold: number
  /** Items registered by this wallet as an issuer; null when the wallet is not a registered issuer. */
  registered: number | null
}

export interface SellerProfile {
  wallet: string
  /** The Issuer account when the wallet is a registered issuer (Issuer.authority). */
  issuer?: IssuerView
  /** The issuer's name, else the shortened address. */
  name: string
  /** A registered issuer the admin approved: a verified shop. */
  verified: boolean
  /** Unix seconds of the earliest on-chain activity: a TransferRecord from or to the wallet, or an item it registered. */
  memberSince: number | null
  /** This seller's listings with their items, newest listing first. */
  listings: { sale: SaleView; item: ItemView }[]
  /** Items the wallet owns that are not among its listings, newest first. */
  unlisted: ItemView[]
  stats: SellerStats
}

export interface ChainData {
  items: readonly ItemView[]
  sales: readonly SaleView[]
  records: readonly RecordView[]
  issuers: readonly IssuerView[]
}

/** The name shown for a wallet: its issuer name when it is a registered issuer, else the shortened address. */
export function walletName(issuers: readonly IssuerView[], wallet: PublicKey | string): string {
  const w = typeof wallet === 'string' ? wallet : wallet.toBase58()
  return issuerOf(issuers, w)?.name.trim() || shorten(w)
}

export function sellerProfile(wallet: PublicKey, d: ChainData): SellerProfile {
  const w = wallet.toBase58()
  const issuer = issuerOf(d.issuers, wallet)
  const listings = listedItems(d.sales, d.items)
    .filter((x) => x.sale.seller.equals(wallet))
    .sort((a, b) => b.sale.createdTs - a.sale.createdTs)
  const listed = new Set(listings.map((x) => x.item.address.toBase58()))
  const owned = d.items.filter((i) => i.owner.equals(wallet))
  const unlisted = owned.filter((i) => !listed.has(i.address.toBase58())).sort((a, b) => b.registeredTs - a.registeredTs)
  const issued = d.items.filter((i) => i.issuer.equals(wallet))
  const sold = d.records.filter((r) => r.from.equals(wallet) && SALE_KINDS.includes(r.kind)).length

  const times = [
    ...d.records.filter((r) => r.from.equals(wallet) || r.to.equals(wallet)).map((r) => r.ts),
    ...issued.map((i) => i.registeredTs),
  ].filter((t) => t > 0)

  return {
    wallet: w,
    issuer,
    name: walletName(d.issuers, w),
    verified: !!issuer?.approved,
    memberSince: times.length ? Math.min(...times) : null,
    listings,
    unlisted,
    stats: {
      listings: listings.length,
      owned: owned.length,
      sold,
      // the issuer's on-chain counter; the polled items when they show more (a counter read before a new registration)
      registered: issuer ? Math.max(issuer.items, issued.length) : null,
    },
  }
}
