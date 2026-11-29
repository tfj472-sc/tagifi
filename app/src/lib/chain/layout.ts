/**
 * Byte offsets inside Halisi accounts that the app filters on with getProgramAccounts (memcmp). They follow the
 * program's account layouts (anchor/programs/halisi/src/lib.rs); test/client.test.ts checks them against the IDL with
 * Anchor's BorshAccountsCoder.
 */

/** TransferRecord: discriminator (8) | item (32) | index u32 | ... */
export const TRANSFER_RECORD_ITEM_OFFSET = 8

/** ReceiptUsed: discriminator (8) | buyer (32) | sale_item (32) | bump */
export const RECEIPT_SALE_ITEM_OFFSET = 40
