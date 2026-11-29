import { PublicKey } from '@solana/web3.js'
import type { BN } from '@anchor-lang/core'
import { toHex } from './format'

export interface ItemView {
  address: PublicKey
  chipHash: string
  issuer: PublicKey
  owner: PublicKey
  stolen: boolean
  name: string
  category: string
  serialHash: number[]
  lastCounter: number
  transferCount: number
  registeredTs: number
  stolenTs: number
  reportHash: number[]
}
export interface IssuerView {
  address: PublicKey
  authority: PublicKey
  name: string
  approved: boolean
  items: number
}
export interface RecordView {
  address: PublicKey
  item: PublicKey
  index: number
  from: PublicKey
  to: PublicKey
  kind: 'Register' | 'Gift' | 'SaleUsdc' | 'SaleMpesa'
  priceUsdc: bigint
  priceKes: bigint
  ts: number
}
export interface SaleView {
  address: PublicKey
  item: PublicKey
  seller: PublicKey
  priceUsdc: bigint
  priceKes: bigint
  createdTs: number
  /** The payment window chosen at listing time: SALE_WINDOW_SECS (in person) or DELIVERY_WINDOW_SECS (lib/sale.ts). */
  windowSecs: number
  /** The only wallet that may pay, or null when anyone may (Pubkey::default() on-chain). */
  reservedBuyer: PublicKey | null
}
/** A ReceiptUsed account: the hash of one M-Pesa receipt, spent on one sale (its address is derived from the hash). */
export interface ReceiptRef {
  address: PublicKey
  buyer: PublicKey
}
export interface ConfigView {
  admin: PublicKey
  tapVerifier: PublicKey
  paymentOracle: PublicKey
  usdcMint: PublicKey
  maxAge: number
}

interface RawItem {
  chipHash: number[]
  issuer: PublicKey
  owner: PublicKey
  status: Record<string, unknown>
  name: string
  category: string
  serialHash: number[]
  lastCounter: number
  transferCount: number
  registeredTs: BN
  stolenTs: BN
  stolenReportHash: number[]
}
export const toItem = (address: PublicKey, a: RawItem): ItemView => ({
  address,
  chipHash: toHex(a.chipHash),
  issuer: a.issuer,
  owner: a.owner,
  stolen: 'stolen' in a.status,
  name: a.name,
  category: a.category,
  serialHash: a.serialHash,
  lastCounter: a.lastCounter,
  transferCount: a.transferCount,
  registeredTs: a.registeredTs.toNumber(),
  stolenTs: a.stolenTs.toNumber(),
  reportHash: a.stolenReportHash,
})

export const toIssuer = (address: PublicKey, a: { authority: PublicKey; name: string; approved: boolean; items: number }): IssuerView => ({
  address,
  ...a,
})

const KINDS = ['register', 'gift', 'saleUsdc', 'saleMpesa'] as const
const KIND_NAMES = { register: 'Register', gift: 'Gift', saleUsdc: 'SaleUsdc', saleMpesa: 'SaleMpesa' } as const
export const toRecord = (
  address: PublicKey,
  a: { item: PublicKey; index: number; from: PublicKey; to: PublicKey; kind: Record<string, unknown>; priceUsdc: BN; priceKes: BN; ts: BN },
): RecordView => {
  const k = KINDS.find((x) => x in a.kind) ?? 'register'
  return {
    address,
    item: a.item,
    index: a.index,
    from: a.from,
    to: a.to,
    kind: KIND_NAMES[k],
    priceUsdc: BigInt(a.priceUsdc.toString()),
    priceKes: BigInt(a.priceKes.toString()),
    ts: a.ts.toNumber(),
  }
}

export const toSale = (
  address: PublicKey,
  a: { item: PublicKey; seller: PublicKey; priceUsdc: BN; priceKes: BN; createdTs: BN; windowSecs: BN; reservedBuyer: PublicKey },
): SaleView => ({
  address,
  item: a.item,
  seller: a.seller,
  priceUsdc: BigInt(a.priceUsdc.toString()),
  priceKes: BigInt(a.priceKes.toString()),
  createdTs: a.createdTs.toNumber(),
  windowSecs: a.windowSecs.toNumber(),
  reservedBuyer: a.reservedBuyer.equals(PublicKey.default) ? null : a.reservedBuyer,
})

export const toConfig = (a: { admin: PublicKey; tapVerifier: PublicKey; paymentOracle: PublicKey; usdcMint: PublicKey; maxAttestationAgeSlots: BN }): ConfigView => ({
  admin: a.admin,
  tapVerifier: a.tapVerifier,
  paymentOracle: a.paymentOracle,
  usdcMint: a.usdcMint,
  maxAge: a.maxAttestationAgeSlots.toNumber(),
})

export const kindLabel: Record<RecordView['kind'], string> = {
  Register: 'Registered by issuer',
  Gift: 'Transferred',
  SaleUsdc: 'Sold (USDC)',
  SaleMpesa: 'Sold (M-Pesa)',
}
