import type { PublicKey } from '@solana/web3.js'
import type { IssuerView, ItemView, RecordView, SaleView } from './model'

/**
 * The joins every page makes over the polled chain data (DataProvider): pure functions, so each page asks the same
 * question the same way. A key may be a PublicKey or its base58 string (route parameters, API results).
 */
type Key = PublicKey | string

const same = (a: PublicKey, b: Key): boolean => (typeof b === 'string' ? a.toBase58() === b : a.equals(b))

/** The item at this Item PDA. */
export const itemAt = (items: readonly ItemView[], address: Key): ItemView | undefined => items.find((i) => same(i.address, address))

/** The item's listing (its Sale account), if it is listed. */
export const saleOf = (sales: readonly SaleView[], item: Key): SaleView | undefined => sales.find((s) => same(s.item, item))

/** The Issuer account of an issuer authority wallet (Item.issuer holds the authority, not the Issuer PDA). */
export const issuerOf = (issuers: readonly IssuerView[], authority: Key): IssuerView | undefined =>
  issuers.find((i) => same(i.authority, authority))

/** The item's TransferRecords (its ownership history), in the order given. */
export const historyOf = (records: readonly RecordView[], item: Key): RecordView[] => records.filter((r) => same(r.item, item))

/** Items owned by `owner`, in the order given. */
export const ownedBy = (items: readonly ItemView[], owner: PublicKey): ItemView[] => items.filter((i) => i.owner.equals(owner))

/** Every listing with its item, skipping listings whose item is unknown or reported stolen. */
export const listedItems = (sales: readonly SaleView[], items: readonly ItemView[]): { sale: SaleView; item: ItemView }[] =>
  sales
    .map((sale) => ({ sale, item: itemAt(items, sale.item) }))
    .filter((x): x is { sale: SaleView; item: ItemView } => !!x.item && !x.item.stolen)
