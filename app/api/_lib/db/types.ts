/**
 * The durable records of the API and the repositories that keep them. Two implementations, picked once per process
 * (db/index.ts): the Redis-style Store (kv.ts: local dev, tests, sandbox, e2e; exactly the keys and TTLs used before)
 * and Supabase Postgres (pg.ts, when POSTGRES_URL is set). Ephemeral data (rate limits, tap replay counters, nonces,
 * simulator state, throttles, webhook dedupe, caches) stays in the Store either way.
 *
 * Retention: every write passes the record's TTL in seconds (the Redis TTL it always had). Postgres keeps it as
 * expires_at, reads skip rows past it and expired rows are purged.
 */
import type { Account, BizApplication } from '../../../shared/api-contract.js'
import type { Order } from '../orders.js'

/** A record and what a compare-and-set needs to know it is unchanged (opaque: the stored JSON, or a row version). */
export interface Versioned<T> {
  value: T
  rev: unknown
}

export interface ProfilesRepo {
  /** The stored profile, as saved. */
  get(userId: string): Promise<Account | null>
  /** The profile whose current wallet is `wallet`. */
  byWallet(wallet: string): Promise<Account | null>
  /**
   * Create or replace a profile (and its wallet index) for ttlSec. 'wallet_taken': another profile holds a.wallet
   * (Postgres: its unique wallet index, e.g. two links of the same wallet at once).
   */
  save(a: Account, previousWallet: string | undefined, ttlSec: number): Promise<'ok' | 'wallet_taken'>
  delete(userId: string): Promise<void>
}

/**
 * Pointers from something to an order. item: the lock that keeps one active order per item; sale: the active order of
 * a sale PDA (M-Pesa checkouts attach to it); courier: sha-256 prefix of a courier token; dlv: `<provider>:<ref>`.
 */
export type OrderLinkKind = 'item' | 'sale' | 'courier' | 'dlv'

export interface OrderLinks {
  get(kind: OrderLinkKind, ref: string): Promise<string | null>
  set(kind: OrderLinkKind, ref: string, orderId: string, ttlSec: number): Promise<void>
  /** Set only if there is none (atomic); true when this call set it. */
  claim(kind: OrderLinkKind, ref: string, orderId: string, ttlSec: number): Promise<boolean>
  /** Point it from `from` (null: none) to `to` (atomic); true when this call did. */
  swap(kind: OrderLinkKind, ref: string, from: string | null, to: string, ttlSec: number): Promise<boolean>
  /** Remove it if it still points to `orderId`. */
  release(kind: OrderLinkKind, ref: string, orderId: string): Promise<void>
}

export interface OrdersRepo {
  get(id: string): Promise<Order | null>
  /** The order and its revision, for replace(). */
  load(id: string): Promise<Versioned<Order> | null>
  /** Compare-and-set: write `next` only if the order is still `prev` (atomic). */
  replace(prev: Versioned<Order>, next: Order, ttlSec: number): Promise<boolean>
  /** A new order, also listed for its buyer (user id) and its seller (wallet). */
  insert(o: Order, ttlSec: number): Promise<void>
  /** The buyer's newest orders first (at most `limit`). */
  byBuyer(userId: string, limit: number): Promise<Order[]>
  /** The seller's (wallet) newest orders first (at most `limit`). */
  bySeller(wallet: string, limit: number): Promise<Order[]>
  links: OrderLinks
}

export interface BizRepo {
  /** The user's application. */
  get(userId: string): Promise<BizApplication | null>
  /** Create or replace the user's application (not approved: it no longer backs its wallet's public badge). */
  put(userId: string, app: BizApplication, prev: BizApplication | null, ttlSec: number): Promise<void>
  byId(id: string): Promise<{ userId: string; app: Versioned<BizApplication> } | null>
  /**
   * An admin decision: `next` (approved or rejected) replaces `prev` if it is still the stored application (Postgres;
   * the Store writes it as before). An approval makes it the business behind its issuer wallet (the newest approval
   * wins); a rejection drops it from there. false: the application changed meanwhile.
   */
  decide(userId: string, prev: Versioned<BizApplication>, next: BizApplication, ttlSec: number): Promise<boolean>
  /** Newest first (by first application), at most `limit`. */
  list(limit: number): Promise<BizApplication[]>
  /** The application last approved for `wallet` (the caller still checks its status and wallet). */
  byApprovedWallet(wallet: string): Promise<BizApplication | null>
}

export interface Repos {
  kind: 'postgres' | 'kv'
  profiles: ProfilesRepo
  orders: OrdersRepo
  biz: BizRepo
}
