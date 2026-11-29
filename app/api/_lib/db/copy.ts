/**
 * One-off copy of the durable records from the Redis store (the KV repositories' keys, kv.ts) into Postgres, for
 * scripts/migrate-kv-to-postgres.ts. Not used by the API.
 *
 * Idempotent: a record is written when Postgres lacks it or holds an older version (updated_at), and left alone
 * otherwise, so a second run writes nothing and records the API already changed in Postgres are never overwritten.
 * Links (item locks, sale, courier and delivery refs) are only added. Retention carries over: expires_at = now + the
 * key's remaining TTL. A record Postgres refuses is counted as failed (with its SQLSTATE) and skipped; a lost
 * connection stops the copy. Counts only: nothing personal is returned or printed.
 */
import type { Account, BizApplication, BizStatus, OrderState } from '../../../shared/api-contract.js'
import type { Order } from '../orders.js'
import { ensureSchema } from './migrate.js'
import { dbErrorCode, isUniqueViolation, type DbPool } from './pool.js'
import { jsonParam } from './pg.js'
import { BIZ_ALL_KEY } from './kv.js'

/** Read access to the store. */
export interface KvSource {
  /** Keys matching a glob pattern (Redis SCAN MATCH). */
  keys(pattern: string): AsyncIterable<string>
  /** The parsed JSON value, null when absent. */
  get(key: string): Promise<unknown>
  /** Remaining time to live in ms; null: no expiry; undefined: the key is gone. */
  pttl(key: string): Promise<number | null | undefined>
}

export interface CopyCount {
  /** keys seen */
  found: number
  /** records that look right (what --apply would consider) */
  valid: number
  /** not a record of this kind (skipped) */
  invalid: number
  /** gone or expired while reading (skipped) */
  expired: number
  /** written to Postgres (new, or newer than the row there) */
  written: number
  /** Postgres already had it, or a newer version */
  kept: number
  /** refused by a unique index (e.g. a wallet another profile holds) */
  conflicts: number
  /** refused by Postgres for another reason (bad data): skipped, the copy goes on */
  failed: number
  /** failed, by SQLSTATE (no record ids: the counts are safe to print) */
  failedCodes: Record<string, number>
}
export type CopyKind = 'profiles' | 'biz_applications' | 'orders' | 'order_links'
export type CopyReport = Record<CopyKind, CopyCount>

const DAY = 86_400
/** Used when a key has no TTL (the API always set one). */
const DEFAULT_TTL: Record<CopyKind, number> = { profiles: 365 * DAY, biz_applications: 2 * 365 * DAY, orders: 14 * DAY, order_links: 14 * DAY }
const LINK_PATTERNS = [
  ['item', 'order-item:'],
  ['sale', 'order-sale:'],
  ['courier', 'order-courier:'],
  ['dlv', 'order-dlv:'],
] as const
const ORDER_STATES: readonly OrderState[] = ['created', 'armed', 'courier_booked', 'picked_up', 'at_door', 'paid', 'completed', 'delivered', 'cancelled', 'returned']
const BIZ_STATUSES: readonly BizStatus[] = ['pending_review', 'approved', 'rejected']

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const isAccount = (v: unknown, userId: string): v is Account => obj(v) && v.userId === userId && str(v.wallet) && num(v.createdAt) && num(v.updatedAt)
const isBiz = (v: unknown): v is BizApplication =>
  obj(v) && str(v.id) && str(v.issuerWallet) && typeof v.status === 'string' && BIZ_STATUSES.includes(v.status as BizStatus) && num(v.createdAt) && num(v.updatedAt)
const isOrder = (v: unknown, id: string): v is Order =>
  obj(v) && v.id === id && str(v.item) && str(v.sale) && str(v.buyer) && str(v.buyerUserId) && str(v.seller) && ORDER_STATES.includes(v.state as OrderState) && num(v.createdAt) && num(v.updatedAt)

const empty = (): CopyCount => ({ found: 0, valid: 0, invalid: 0, expired: 0, written: 0, kept: 0, conflicts: 0, failed: 0, failedCodes: {} })

interface Row {
  table: string
  /** primary key columns and values */
  key: Record<string, unknown>
  /** every other column */
  cols: Record<string, unknown>
  /** null: links (insert only) */
  updatedAt: Date | null
}

/** Insert, or replace an older row (compare-and-set on updated_at); never a newer one. Column names are constants. */
async function write(pool: DbPool, r: Row): Promise<'written' | 'kept' | 'conflict'> {
  const keyCols = Object.keys(r.key)
  const keyVals = Object.values(r.key)
  const where = keyCols.map((k, i) => `${k} = $${i + 1}`).join(' and ')
  const exists = async () => (await pool.query(`select updated_at from ${r.table} where ${where}`, keyVals)).rows[0] as { updated_at?: Date } | undefined
  const cur = r.updatedAt ? await exists() : undefined
  if (!cur) {
    const cols = [...keyCols, ...Object.keys(r.cols)]
    const vals = [...keyVals, ...Object.values(r.cols)]
    try {
      await pool.query(`insert into ${r.table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals)
      return 'written'
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      // the primary key (written meanwhile, or a link already there) or another unique index
      return r.updatedAt === null || (await exists()) ? 'kept' : 'conflict'
    }
  }
  if (!(cur.updated_at instanceof Date) || cur.updated_at.getTime() >= r.updatedAt!.getTime()) return 'kept'
  const set = Object.keys(r.cols).map((k, i) => `${k} = $${keyVals.length + i + 1}`)
  const extra = r.table === 'tagifi_orders' || r.table === 'tagifi_biz_applications' ? ', version = version + 1' : ''
  try {
    const res = await pool.query(`update ${r.table} set ${set.join(', ')}${extra} where ${where} and updated_at = $${keyVals.length + set.length + 1}`, [
      ...keyVals,
      ...Object.values(r.cols),
      cur.updated_at,
    ])
    return res.rowCount === 1 ? 'written' : 'kept'
  } catch (err) {
    if (isUniqueViolation(err)) return 'conflict'
    throw err
  }
}

/**
 * Read every durable record of the store and, with `apply`, write it to Postgres (migrating the schema first).
 * Without `apply` nothing is written anywhere and `pool` may be null.
 */
export async function copyKvToPostgres(src: KvSource, pool: DbPool | null, o: { apply: boolean; nowMs?: number; pgMem?: boolean }): Promise<CopyReport> {
  if (o.apply && !pool) throw new Error('--apply needs a Postgres pool')
  const nowMs = o.nowMs ?? Date.now()
  const report: CopyReport = { profiles: empty(), biz_applications: empty(), orders: empty(), order_links: empty() }
  if (o.apply) await ensureSchema(pool!, { pgMem: o.pgMem })

  const expiry = async (key: string, kind: CopyKind, fallbackSec = DEFAULT_TTL[kind]): Promise<Date | null> => {
    const ttl = await src.pttl(key)
    if (ttl === undefined || (ttl !== null && ttl <= 0)) return null
    return new Date(nowMs + (ttl ?? fallbackSec * 1000))
  }
  const put = async (kind: CopyKind, r: Row) => {
    const c = report[kind]
    c.valid++
    if (!o.apply) return
    let res: Awaited<ReturnType<typeof write>>
    try {
      res = await write(pool!, r)
    } catch (err) {
      // one record Postgres refuses (its data) must not stop the copy of the others; losing the database still does
      if (dbErrorCode(err) !== 'DB_ERROR') throw err
      const code = (err as { code?: unknown } | null)?.code
      const k = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'other'
      c.failed++
      c.failedCodes[k] = (c.failedCodes[k] ?? 0) + 1
      return
    }
    c[res === 'conflict' ? 'conflicts' : res]++
  }

  for await (const key of src.keys('acct:*')) {
    const c = report.profiles
    c.found++
    const userId = key.slice('acct:'.length)
    const a = await src.get(key)
    const exp = await expiry(key, 'profiles')
    if (a === null || !exp) c.expired++
    else if (!isAccount(a, userId)) c.invalid++
    else
      await put('profiles', {
        table: 'tagifi_profiles',
        key: { user_id: userId },
        cols: { wallet: a.wallet, body: jsonParam(a), created_at: new Date(a.createdAt), updated_at: new Date(a.updatedAt), expires_at: exp },
        updatedAt: new Date(a.updatedAt),
      })
  }

  for await (const key of src.keys('biz:*')) {
    if (key === BIZ_ALL_KEY) continue
    const c = report.biz_applications
    c.found++
    const userId = key.slice('biz:'.length)
    const a = await src.get(key)
    const exp = await expiry(key, 'biz_applications')
    if (a === null || !exp) c.expired++
    else if (!isBiz(a)) c.invalid++
    else {
      // the public badge: only the application the store's biz-wallet index points to
      const approved = a.status === 'approved' && (await src.get(`biz-wallet:${a.issuerWallet}`)) === userId ? a.issuerWallet : null
      await put('biz_applications', {
        table: 'tagifi_biz_applications',
        key: { user_id: userId },
        cols: {
          id: a.id,
          issuer_wallet: a.issuerWallet,
          status: a.status,
          approved_wallet: approved,
          body: jsonParam(a),
          created_at: new Date(a.createdAt),
          updated_at: new Date(a.updatedAt),
          expires_at: exp,
        },
        updatedAt: new Date(a.updatedAt),
      })
    }
  }

  for await (const key of src.keys('order:*')) {
    const c = report.orders
    c.found++
    const id = key.slice('order:'.length)
    const x = await src.get(key)
    const exp = await expiry(key, 'orders')
    if (x === null || !exp) c.expired++
    else if (!isOrder(x, id)) c.invalid++
    else
      await put('orders', {
        table: 'tagifi_orders',
        key: { id },
        cols: {
          item: x.item,
          sale: x.sale,
          buyer: x.buyer,
          buyer_user_id: x.buyerUserId,
          seller: x.seller,
          state: x.state,
          body: jsonParam(x),
          created_at: new Date(x.createdAt),
          updated_at: new Date(x.updatedAt),
          expires_at: exp,
        },
        updatedAt: new Date(x.updatedAt),
      })
  }

  for (const [kind, prefix] of LINK_PATTERNS) {
    for await (const key of src.keys(`${prefix}*`)) {
      const c = report.order_links
      c.found++
      const orderId = await src.get(key)
      const exp = await expiry(key, 'order_links', kind === 'item' || kind === 'sale' ? 3 * DAY : 14 * DAY)
      if (orderId === null || !exp) c.expired++
      else if (typeof orderId !== 'string' || !/^ord_[A-Za-z0-9_-]{8,40}$/.test(orderId)) c.invalid++
      else await put('order_links', { table: 'tagifi_order_links', key: { kind, ref: key.slice(prefix.length) }, cols: { order_id: orderId, expires_at: exp }, updatedAt: null })
    }
  }
  return report
}
