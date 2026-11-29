import { useMemo } from 'react'
import type { PublicKey } from '@solana/web3.js'
import { useData } from '../../hooks/useData'
import type { ItemView, RecordView, SaleView } from '../../lib/model'

export interface BizData {
  /** Items whose issuer is this business, newest first. */
  items: ItemView[]
  /** base58 item address -> item. */
  byAddress: Map<string, ItemView>
  /** Listings of those items (not stolen). */
  listings: { sale: SaleView; item: ItemView }[]
  /** Paid sales (SaleUsdc / SaleMpesa) of those items, newest first: first sales by the business and resales. */
  sales: RecordView[]
  /** Every TransferRecord of those items, newest first. */
  records: RecordView[]
  /** Items still owned by the business. */
  inStock: ItemView[]
  stolen: ItemView[]
  /** Sales where the business was the seller. */
  soldByMe: RecordView[]
  totals: { kes: bigint; usdc: bigint }
}

const isSale = (r: RecordView) => r.kind === 'SaleUsdc' || r.kind === 'SaleMpesa'

/** The issuer's view of the polled chain data (DataProvider): its items, their listings, sales and stolen reports. */
export function useBizData(wallet: PublicKey): BizData & { loaded: boolean; error: string | null } {
  const { items, sales, records, loaded, error } = useData()
  const me = wallet.toBase58()
  const data = useMemo<BizData>(() => {
    const mine = items.filter((i) => i.issuer.toBase58() === me)
    const byAddress = new Map(mine.map((i) => [i.address.toBase58(), i]))
    const recs = records.filter((r) => byAddress.has(r.item.toBase58())).sort((a, b) => b.ts - a.ts || b.index - a.index)
    const paid = recs.filter(isSale)
    const soldByMe = paid.filter((r) => r.from.toBase58() === me)
    const listings = sales
      .map((sale) => ({ sale, item: byAddress.get(sale.item.toBase58()) }))
      .filter((x): x is { sale: SaleView; item: ItemView } => !!x.item && !x.item.stolen)
    return {
      items: mine,
      byAddress,
      listings,
      sales: paid,
      records: recs,
      inStock: mine.filter((i) => i.owner.toBase58() === me),
      stolen: mine.filter((i) => i.stolen),
      soldByMe,
      totals: {
        kes: soldByMe.filter((r) => r.kind === 'SaleMpesa').reduce((a, r) => a + r.priceKes, 0n),
        usdc: soldByMe.filter((r) => r.kind === 'SaleUsdc').reduce((a, r) => a + r.priceUsdc, 0n),
      },
    }
  }, [items, sales, records, me])
  return { ...data, loaded, error }
}
