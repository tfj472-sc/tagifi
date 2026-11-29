import type { PublicKey } from '@solana/web3.js'
import { toIssuer, toItem, toRecord, toSale } from '../model'
import type { IssuerView, ItemView, ReceiptRef, RecordView, SaleView } from '../model'
import { issuerPda, salePda } from '../pdas'
import type { HalisiProgram } from '../program'
import { RECEIPT_SALE_ITEM_OFFSET, TRANSFER_RECORD_ITEM_OFFSET } from './layout'

/** One item as read straight from the chain, not from the shared 10-second poll. */
export interface ItemBundle {
  item: ItemView | null
  issuer: IssuerView | null
  sale: SaleView | null
  records: RecordView[]
}

/**
 * Item, its listing, its issuer and its ownership history, fetched now (the tap result page uses this so the verdict
 * reflects the chain at the moment of the tap). Records are in the RPC's order.
 */
export async function fetchItemBundle(program: HalisiProgram, item: PublicKey): Promise<ItemBundle> {
  const [it, sale] = await Promise.all([program.account.item.fetchNullable(item), program.account.sale.fetchNullable(salePda(item))])
  // Item.issuer is the issuer's authority wallet; the Issuer account lives at its PDA.
  const issuer = it ? await program.account.issuer.fetchNullable(issuerPda(it.issuer)) : null
  const recs = it ? await program.account.transferRecord.all([{ memcmp: { offset: TRANSFER_RECORD_ITEM_OFFSET, bytes: item.toBase58() } }]) : []
  return {
    item: it ? toItem(item, it) : null,
    issuer: issuer && it ? toIssuer(issuerPda(it.issuer), issuer) : null,
    sale: sale ? toSale(salePda(item), sale) : null,
    records: recs.map((r) => toRecord(r.publicKey, r.account)),
  }
}

/** The M-Pesa receipts spent on an item's sales (ReceiptUsed accounts whose sale_item is `item`, base58). */
export async function fetchReceiptsForItem(program: HalisiProgram, item: string): Promise<ReceiptRef[]> {
  const rs = await program.account.receiptUsed.all([{ memcmp: { offset: RECEIPT_SALE_ITEM_OFFSET, bytes: item } }])
  return rs.map((r) => ({ address: r.publicKey, buyer: r.account.buyer }))
}
