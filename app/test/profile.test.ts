import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Keypair, PublicKey } from '@solana/web3.js'
import type { IssuerView, ItemView, RecordView, SaleView } from '../src/lib/model'
import { SALE_KINDS, sellerProfile, walletName } from '../src/lib/sellerProfile'

// The public seller profile (#/u?w=<wallet>, src/pages/ProfilePage.tsx): every number comes from the chain data the
// app already polls, counted by the pure sellerProfile (src/lib/sellerProfile.ts).
const key = () => Keypair.generate().publicKey
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const item = (o: { owner: PublicKey; issuer: PublicKey; stolen?: boolean; ts?: number; name?: string }): ItemView => ({
  address: key(),
  chipHash: '00',
  issuer: o.issuer,
  owner: o.owner,
  stolen: !!o.stolen,
  name: o.name ?? 'Item',
  category: 'phone',
  serialHash: [],
  lastCounter: 0,
  transferCount: 0,
  registeredTs: o.ts ?? 0,
  stolenTs: 0,
  reportHash: [],
})
const sale = (it: ItemView, seller: PublicKey, createdTs = 100): SaleView => ({
  address: key(),
  item: it.address,
  seller,
  priceUsdc: 1_000_000n,
  priceKes: 0n,
  createdTs,
  windowSecs: 600,
  reservedBuyer: null,
})
const record = (it: ItemView, from: PublicKey, to: PublicKey, kind: RecordView['kind'], ts: number): RecordView => ({
  address: key(),
  item: it.address,
  index: 0,
  from,
  to,
  kind,
  priceUsdc: 0n,
  priceKes: 0n,
  ts,
})
const issuerView = (authority: PublicKey, name: string, approved: boolean, items: number): IssuerView => ({ address: key(), authority, name, approved, items })

test('seller profile: an approved shop counts its listings, owned items, sales and registrations', () => {
  const shop = key()
  const buyer = key()
  const other = key()
  const listedA = item({ owner: shop, issuer: shop, ts: 2_000, name: 'Macbook' })
  const listedB = item({ owner: shop, issuer: shop, ts: 3_000 })
  const kept = item({ owner: shop, issuer: shop, ts: 4_000 })
  const soldOne = item({ owner: buyer, issuer: shop, ts: 1_500 })
  const othersItem = item({ owner: other, issuer: other, ts: 500 })
  const items = [listedA, listedB, kept, soldOne, othersItem]
  const sales = [sale(listedA, shop, 200), sale(listedB, shop, 300), sale(othersItem, other)]
  const records = [
    record(listedA, shop, shop, 'Register', 2_000),
    record(soldOne, shop, shop, 'Register', 1_500),
    record(soldOne, shop, buyer, 'SaleUsdc', 1_800),
    record(soldOne, buyer, buyer, 'Gift', 1_900),
    record(othersItem, other, buyer, 'SaleMpesa', 600),
  ]
  const issuers = [issuerView(shop, 'Towa', true, 4), issuerView(other, 'Other shop', false, 1)]
  const p = sellerProfile(shop, { items, sales, records, issuers })

  assert.equal(p.name, 'Towa')
  assert.equal(p.verified, true)
  assert.equal(p.wallet, shop.toBase58())
  assert.deepEqual(p.stats, { listings: 2, owned: 3, sold: 1, registered: 4 })
  // newest listing first; owned and not listed: only the kept item
  assert.deepEqual(p.listings.map((x) => x.item.address.toBase58()), [listedB.address.toBase58(), listedA.address.toBase58()])
  assert.deepEqual(p.unlisted.map((i) => i.address.toBase58()), [kept.address.toBase58()])
  // the earliest record or registration involving the wallet
  assert.equal(p.memberSince, 1_500)
})

test('seller profile: a buyer (not an issuer) has no Registered count and the shortened address as its name', () => {
  const shop = key()
  const buyer = key()
  const bought = item({ owner: buyer, issuer: shop, ts: 1_000 })
  const resold = item({ owner: buyer, issuer: shop, ts: 1_100 })
  const records = [record(bought, shop, buyer, 'SaleUsdc', 1_200), record(resold, shop, buyer, 'Gift', 1_300)]
  const sales = [sale(resold, buyer)]
  const p = sellerProfile(buyer, { items: [bought, resold], sales, records, issuers: [issuerView(shop, 'Towa', true, 2)] })

  assert.equal(p.issuer, undefined)
  assert.equal(p.verified, false)
  const b = buyer.toBase58()
  assert.equal(p.name, `${b.slice(0, 4)}…${b.slice(-4)}`)
  // buying is not selling: only records FROM the wallet of a sale kind count as sold
  assert.deepEqual(p.stats, { listings: 1, owned: 2, sold: 0, registered: null })
  assert.equal(p.memberSince, 1_200)
})

test('seller profile: stolen and unknown listings are skipped, a stolen item still counts as owned', () => {
  const w = key()
  const issuer = key()
  const stolen = item({ owner: w, issuer, stolen: true })
  const ghost = item({ owner: w, issuer }) // its Sale names an item the app has not loaded
  const p = sellerProfile(w, { items: [stolen], sales: [sale(stolen, w), sale(ghost, w)], records: [], issuers: [] })
  assert.equal(p.stats.listings, 0)
  assert.equal(p.stats.owned, 1)
  assert.deepEqual(p.unlisted, [stolen])
  assert.equal(p.memberSince, null)
})

test('seller profile: an unapproved issuer is not verified; Registered never shows less than the items seen', () => {
  const w = key()
  const items = [item({ owner: w, issuer: w, ts: 10 }), item({ owner: key(), issuer: w, ts: 20 })]
  const p = sellerProfile(w, { items, sales: [], records: [], issuers: [issuerView(w, '  ', false, 1)] })
  assert.equal(p.verified, false)
  assert.ok(p.issuer)
  // a blank issuer name falls back to the address
  assert.equal(p.name, walletName([], w))
  assert.equal(p.stats.registered, 2)
  assert.equal(p.memberSince, 10)
  assert.deepEqual(SALE_KINDS, ['SaleUsdc', 'SaleMpesa'])
})

test('seller profile: the route is public, lazy, and linked from the Marketplace and the item page', () => {
  assert.match(src('hooks/useRoute.ts'), /'u',\n\] as const/)
  assert.match(src('hooks/useRoute.ts'), /export const profileHref = \(wallet: string\) => hrefTo\('u', `w=\$\{encodeURIComponent\(wallet\)\}`\)/)
  assert.match(src('auth/gate.ts'), /PUBLIC_ROUTES: readonly Route\[\] = \['t', 'courier', 'u'\]/)
  assert.match(src('App.tsx'), /u: \(\) => import\('\.\/pages\/ProfilePage'\)/)
  assert.match(src('pages/ShopPage.tsx'), /seller=\{\{ wallet: sale\.seller\.toBase58\(\), name: walletName\(issuers, sale\.seller\) \}\}/)
  assert.match(src('components/ItemCard.tsx'), /<Link href=\{profileHref\(seller\.wallet\)\}/)
  const itemPage = src('pages/ItemPage.tsx')
  assert.match(itemPage, /<Link href=\{profileHref\(item\.issuer\.toBase58\(\)\)\}>/)
  assert.match(itemPage, /<Link href=\{profileHref\(item\.owner\.toBase58\(\)\)\}/)
  // the page reads the chain only: no API client
  assert.doesNotMatch(src('pages/ProfilePage.tsx'), /lib\/api'/)
})
