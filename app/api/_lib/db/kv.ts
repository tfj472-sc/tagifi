/**
 * The repositories on the Redis-style Store (Upstash, or memory locally): the keys, TTLs and calls the API always used,
 * so local dev, the tests, the sandbox and e2e behave exactly as before. Used when POSTGRES_URL is unset.
 *
 *   acct:<userId> -> Account, acct-wallet:<wallet> -> userId
 *   order:<id> -> Order, orders-buyer:<userId> / orders-seller:<wallet> -> newest order ids,
 *   order-item:<item> (lock), order-sale:<sale>, order-courier:<sha256(token)>, order-dlv:<provider>:<ref> -> order id
 *   biz:<userId> -> BizApplication, biz-id:<id> -> userId, biz-wallet:<wallet> -> userId (approved), biz:all -> ids
 */
import type { Account, BizApplication } from '../../../shared/api-contract.js'
import type { Order } from '../orders.js'
import { getStore } from '../store.js'
import type { BizRepo, OrderLinkKind, OrderLinks, OrdersRepo, ProfilesRepo, Repos } from './types.js'

export const accountKey = (userId: string) => `acct:${userId}`
export const walletKey = (wallet: string) => `acct-wallet:${wallet}`

export const orderKey = (id: string) => `order:${id}`
/** Orders listed per buyer and per seller. */
export const ORDER_LIST_MAX = 100
const buyerListKey = (userId: string) => `orders-buyer:${userId}`
const sellerListKey = (wallet: string) => `orders-seller:${wallet}`
const LINK_PREFIX: Record<OrderLinkKind, string> = { item: 'order-item:', sale: 'order-sale:', courier: 'order-courier:', dlv: 'order-dlv:' }
export const linkKey = (kind: OrderLinkKind, ref: string) => `${LINK_PREFIX[kind]}${ref}`

export const bizKey = (userId: string) => `biz:${userId}`
export const bizIdKey = (id: string) => `biz-id:${id}`
export const bizWalletKey = (wallet: string) => `biz-wallet:${wallet}`
export const BIZ_ALL_KEY = 'biz:all'
export const BIZ_ALL_MAX = 500

const profiles: ProfilesRepo = {
  get: (userId) => getStore().get<Account>(accountKey(userId)),
  async byWallet(wallet) {
    const store = getStore()
    const userId = await store.get<string>(walletKey(wallet))
    if (!userId) return null
    const a = await store.get<Account>(accountKey(userId))
    return a && a.wallet === wallet ? a : null
  },
  async save(a, previousWallet, ttlSec) {
    const store = getStore()
    await store.set(accountKey(a.userId), a, ttlSec)
    await store.set(walletKey(a.wallet), a.userId, ttlSec)
    if (previousWallet && previousWallet !== a.wallet && (await store.get<string>(walletKey(previousWallet))) === a.userId) await store.del(walletKey(previousWallet))
    return 'ok'
  },
  async delete(userId) {
    const store = getStore()
    const prev = await store.get<Account>(accountKey(userId))
    if (prev && (await store.get<string>(walletKey(prev.wallet))) === userId) await store.del(walletKey(prev.wallet))
    await store.del(accountKey(userId))
  },
}

const links: OrderLinks = {
  get: (kind, ref) => getStore().get<string>(linkKey(kind, ref)),
  set: (kind, ref, orderId, ttlSec) => getStore().set(linkKey(kind, ref), orderId, ttlSec),
  claim: (kind, ref, orderId, ttlSec) => getStore().setNX(linkKey(kind, ref), orderId, ttlSec),
  swap: (kind, ref, from, to, ttlSec) => getStore().cas(linkKey(kind, ref), from, to, ttlSec),
  async release(kind, ref, orderId) {
    const store = getStore()
    if ((await store.get<string>(linkKey(kind, ref))) === orderId) await store.del(linkKey(kind, ref))
  },
}

async function ordersAt(listKey: string, limit: number): Promise<Order[]> {
  const store = getStore()
  const out: Order[] = []
  for (const id of await store.lrange<string>(listKey, limit)) {
    const o = await store.get<Order>(orderKey(id))
    if (o) out.push(o)
  }
  return out
}

const orders: OrdersRepo = {
  get: (id) => getStore().get<Order>(orderKey(id)),
  async load(id) {
    const o = await getStore().get<Order>(orderKey(id))
    return o ? { value: o, rev: o } : null
  },
  // compare-and-set on the stored JSON text (the value as it was read)
  replace: (prev, next, ttlSec) => getStore().cas(orderKey(prev.value.id), prev.rev, next, ttlSec),
  async insert(o, ttlSec) {
    const store = getStore()
    await store.set(orderKey(o.id), o, ttlSec)
    await store.lpush(buyerListKey(o.buyerUserId), o.id, ORDER_LIST_MAX, ttlSec)
    await store.lpush(sellerListKey(o.seller), o.id, ORDER_LIST_MAX, ttlSec)
  },
  byBuyer: (userId, limit) => ordersAt(buyerListKey(userId), limit),
  bySeller: (wallet, limit) => ordersAt(sellerListKey(wallet), limit),
  links,
}

const biz: BizRepo = {
  get: (userId) => getStore().get<BizApplication>(bizKey(userId)),
  async put(userId, app, prev, ttlSec) {
    const store = getStore()
    if (prev?.status === 'approved' && (await store.get<string>(bizWalletKey(prev.issuerWallet))) === userId) await store.del(bizWalletKey(prev.issuerWallet))
    await store.set(bizKey(userId), app, ttlSec)
    await store.set(bizIdKey(app.id), userId, ttlSec)
    if (!prev) await store.lpush(BIZ_ALL_KEY, app.id, BIZ_ALL_MAX, 0)
  },
  async byId(id) {
    const store = getStore()
    const userId = await store.get<string>(bizIdKey(id))
    const a = userId ? await store.get<BizApplication>(bizKey(userId)) : null
    return userId && a ? { userId, app: { value: a, rev: a } } : null
  },
  async decide(userId, _prev, next, ttlSec) {
    const store = getStore()
    await store.set(bizKey(userId), next, ttlSec)
    if (next.status === 'approved') await store.set(bizWalletKey(next.issuerWallet), userId, ttlSec)
    else if ((await store.get<string>(bizWalletKey(next.issuerWallet))) === userId) await store.del(bizWalletKey(next.issuerWallet))
    return true
  },
  async list(limit) {
    const store = getStore()
    const out: BizApplication[] = []
    for (const id of await store.lrange<string>(BIZ_ALL_KEY, Math.min(limit, BIZ_ALL_MAX))) {
      const userId = await store.get<string>(bizIdKey(id))
      const a = userId ? await store.get<BizApplication>(bizKey(userId)) : null
      if (a && a.id === id) out.push(a)
    }
    return out
  },
  async byApprovedWallet(wallet) {
    const store = getStore()
    const userId = await store.get<string>(bizWalletKey(wallet))
    return userId ? store.get<BizApplication>(bizKey(userId)) : null
  },
}

export const kvRepos = (): Repos => ({ kind: 'kv', profiles, orders, biz })
