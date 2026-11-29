/**
 * The repositories on Postgres (schema.ts). Each record is its JSON body plus the columns queried by; state changes
 * that the Store did with compare-and-set or set-if-absent are conditional UPDATEs (a version column), plain INSERTs
 * against a key or unique index (23505 = taken) and, where several rows change together, one transaction.
 *
 * Retention: expires_at = now + the TTL the Store used; reads skip expired rows and purgeExpired() deletes them (at
 * most hourly per instance). Errors that mean the database cannot be reached answer 503 (and name only a code in
 * the log); anything else is a bug and surfaces as 500.
 */
import type { Account, BizApplication } from '../../../shared/api-contract.js'
import type { Order } from '../orders.js'
import { ApiError } from '../util.js'
import { ensureSchema, type MigrateOptions } from './migrate.js'
import { dbErrorCode, isUniqueViolation, STATEMENT_TIMEOUT, type DbClient, type DbPool, type DbResult } from './pool.js'
import { TABLES } from './schema.js'
import type { BizRepo, OrderLinks, OrdersRepo, ProfilesRepo, Repos, Versioned } from './types.js'

/** Expired rows are deleted at most this often per instance. */
export const PURGE_EVERY_MS = 3600_000

// a UTF-16 surrogate without its other half (e.g. an emoji cut in two by a length limit, or a raw "\ud800" in a body)
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/**
 * A string Postgres can store as text or jsonb: the NUL character is dropped (text cannot hold it, jsonb refuses its
 * escape) and a lone surrogate becomes U+FFFD (jsonb insists on correct surrogate pairs: 22P02 otherwise).
 */
export const pgString = (s: string): string => {
  const t = s.includes('\u0000') ? s.replaceAll('\u0000', '') : s
  return t.replace(LONE_SURROGATE, '\ufffd')
}

/** JSON for a jsonb parameter: every string value through pgString. */
export const jsonParam = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'string' ? pgString(x) : x))

/** A Date for a timestamptz parameter (unix ms; a bad value counts as now). */
const at = (ms: number): Date => new Date(Number.isFinite(ms) ? ms : Date.now())
const until = (ttlSec: number, nowMs = Date.now()): Date => new Date(nowMs + Math.max(1, ttlSec) * 1000)

/**
 * Failures of the database settings (not fixed by trying again): the URL, the login, the database, the schema. TLS
 * failures are not among them: a dropped handshake looks the same as a wrong certificate (/api/health tells them apart).
 */
const CONFIG_CODES = ['DB_CONFIG', 'DB_AUTH', 'DB_NOT_FOUND', 'DB_MIGRATION']

/**
 * Failures that mean "no database just now" become 503: DB_UNAVAILABLE (try again in a moment) for an outage, a
 * timeout or a full pool, MISCONFIGURED for wrong settings. The log line names only the code.
 */
export function unavailable(err: unknown): never {
  if (err instanceof ApiError) throw err
  const code = dbErrorCode(err)
  if (code === 'DB_ERROR') throw err
  console.warn(`postgres: ${code}`)
  if (CONFIG_CODES.includes(code)) throw new ApiError(503, 'MISCONFIGURED', 'The server cannot use its database. Ask the operator to check /api/health.')
  throw new ApiError(503, 'DB_UNAVAILABLE', 'The database is not reachable just now. Try again in a moment.')
}

/**
 * Text parameters must not hold NUL (Postgres text cannot: 22021, a 500). Values that reach SQL are validated by
 * their callers (ids, wallets); this is the last line: a 400 instead of a driver error in the log.
 */
function checkParams(values: unknown[]): void {
  for (const v of values) if (typeof v === 'string' && v.includes('\u0000')) throw new ApiError(400, 'BAD_REQUEST', 'A value holds a NUL character')
}

export function pgRepos(getPool: () => DbPool, o: MigrateOptions = {}): Repos {
  let purgedAt = 0

  async function db(): Promise<DbPool> {
    const pool = getPool()
    await ensureSchema(pool, o)
    if (Date.now() - purgedAt > PURGE_EVERY_MS) {
      purgedAt = Date.now()
      await purgeExpired(pool).catch((err: unknown) => console.warn(`postgres: purge skipped (${dbErrorCode(err)})`))
    }
    return pool
  }
  const q = async (text: string, values: unknown[]): Promise<DbResult> => {
    checkParams(values)
    try {
      return await (await db()).query(text, values)
    } catch (err) {
      unavailable(err)
    }
  }
  const first = async <T>(text: string, values: unknown[]): Promise<T | null> => ((await q(text, values)).rows[0]?.body as T | undefined) ?? null
  const bodies = async <T>(text: string, values: unknown[]): Promise<T[]> => (await q(text, values)).rows.map((r) => r.body as T)

  /** fn inside BEGIN ... COMMIT (ROLLBACK when it throws), with the server-side statement timeout. */
  async function tx<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
    let c: DbClient
    try {
      c = await (await db()).connect()
    } catch (err) {
      unavailable(err)
    }
    let broken: Error | undefined
    try {
      await c.query('begin')
      if (!o.pgMem) await c.query(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`)
      const r = await fn(c)
      await c.query('commit')
      return r
    } catch (err) {
      await c.query('rollback').catch((e: Error) => {
        broken = e
      })
      unavailable(err)
    } finally {
      c.release(broken)
    }
  }

  const profiles: ProfilesRepo = {
    get: (userId) => first<Account>('select body from tagifi_profiles where user_id = $1 and expires_at > $2', [userId, new Date()]),
    async byWallet(wallet) {
      const a = await first<Account>('select body from tagifi_profiles where wallet = $1 and expires_at > $2', [wallet, new Date()])
      return a && a.wallet === wallet ? a : null
    },
    async save(a, _previousWallet, ttlSec) {
      const now = new Date()
      // an expired profile no longer holds its wallet
      await q('delete from tagifi_profiles where wallet = $1 and user_id <> $2 and expires_at <= $3', [a.wallet, a.userId, now])
      try {
        await q(
          `insert into tagifi_profiles (user_id, wallet, body, created_at, updated_at, expires_at) values ($1, $2, $3::jsonb, $4, $5, $6)
           on conflict (user_id) do update set wallet = excluded.wallet, body = excluded.body, created_at = excluded.created_at,
             updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
          [a.userId, a.wallet, jsonParam(a), at(a.createdAt), at(a.updatedAt), until(ttlSec, now.getTime())],
        )
      } catch (err) {
        // the user id is the conflict target, so a unique violation is the wallet index
        if (isUniqueViolation(err)) return 'wallet_taken'
        throw err
      }
      return 'ok'
    },
    async delete(userId) {
      await q('delete from tagifi_profiles where user_id = $1', [userId])
    },
  }

  const links: OrderLinks = {
    async get(kind, ref) {
      const r = await q('select order_id from tagifi_order_links where kind = $1 and ref = $2 and expires_at > $3', [kind, ref, new Date()])
      return (r.rows[0]?.order_id as string | undefined) ?? null
    },
    async set(kind, ref, orderId, ttlSec) {
      await q(
        `insert into tagifi_order_links (kind, ref, order_id, expires_at) values ($1, $2, $3, $4)
         on conflict (kind, ref) do update set order_id = excluded.order_id, expires_at = excluded.expires_at`,
        [kind, ref, orderId, until(ttlSec)],
      )
    },
    async claim(kind, ref, orderId, ttlSec) {
      const now = new Date()
      await q('delete from tagifi_order_links where kind = $1 and ref = $2 and expires_at <= $3', [kind, ref, now])
      try {
        // a plain insert against the primary key: of two concurrent claims exactly one succeeds
        await q('insert into tagifi_order_links (kind, ref, order_id, expires_at) values ($1, $2, $3, $4)', [kind, ref, orderId, until(ttlSec, now.getTime())])
        return true
      } catch (err) {
        if (isUniqueViolation(err)) return false
        throw err
      }
    },
    async swap(kind, ref, from, to, ttlSec) {
      if (from === null) return links.claim(kind, ref, to, ttlSec)
      const now = new Date()
      const r = await q('update tagifi_order_links set order_id = $4, expires_at = $5 where kind = $1 and ref = $2 and order_id = $3 and expires_at > $6', [
        kind,
        ref,
        from,
        to,
        until(ttlSec, now.getTime()),
        now,
      ])
      return r.rowCount === 1
    },
    async release(kind, ref, orderId) {
      await q('delete from tagifi_order_links where kind = $1 and ref = $2 and order_id = $3', [kind, ref, orderId])
    },
  }

  const orders: OrdersRepo = {
    get: (id) => first<Order>('select body from tagifi_orders where id = $1 and expires_at > $2', [id, new Date()]),
    async load(id) {
      const r = await q('select body, version from tagifi_orders where id = $1 and expires_at > $2', [id, new Date()])
      const row = r.rows[0]
      return row ? { value: row.body as Order, rev: Number(row.version) } : null
    },
    async replace(prev, next, ttlSec) {
      const now = new Date()
      const r = await q(
        `update tagifi_orders set body = $3::jsonb, state = $4, updated_at = $5, expires_at = $6, version = version + 1
         where id = $1 and version = $2 and expires_at > $7`,
        [prev.value.id, prev.rev, jsonParam(next), next.state, at(next.updatedAt), until(ttlSec, now.getTime()), now],
      )
      return r.rowCount === 1
    },
    async insert(x, ttlSec) {
      await q(
        `insert into tagifi_orders (id, item, sale, buyer, buyer_user_id, seller, state, body, version, created_at, updated_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 1, $9, $10, $11)`,
        [x.id, x.item, x.sale, x.buyer, x.buyerUserId, x.seller, x.state, jsonParam(x), at(x.createdAt), at(x.updatedAt), until(ttlSec)],
      )
    },
    byBuyer: (userId, limit) =>
      bodies<Order>('select body from tagifi_orders where buyer_user_id = $1 and expires_at > $2 order by created_at desc limit $3', [userId, new Date(), limit]),
    bySeller: (wallet, limit) =>
      bodies<Order>('select body from tagifi_orders where seller = $1 and expires_at > $2 order by created_at desc limit $3', [wallet, new Date(), limit]),
    links,
  }

  const biz: BizRepo = {
    get: (userId) => first<BizApplication>('select body from tagifi_biz_applications where user_id = $1 and expires_at > $2', [userId, new Date()]),
    async put(userId, app, _prev, ttlSec) {
      // not approved (an application under review): it backs no public badge, so approved_wallet is cleared
      await q(
        `insert into tagifi_biz_applications (user_id, id, issuer_wallet, status, approved_wallet, body, version, created_at, updated_at, expires_at)
         values ($1, $2, $3, $4, null, $5::jsonb, 1, $6, $7, $8)
         on conflict (user_id) do update set id = excluded.id, issuer_wallet = excluded.issuer_wallet, status = excluded.status, approved_wallet = null,
           body = excluded.body, version = tagifi_biz_applications.version + 1, created_at = excluded.created_at, updated_at = excluded.updated_at,
           expires_at = excluded.expires_at`,
        [userId, app.id, app.issuerWallet, app.status, jsonParam(app), at(app.createdAt), at(app.updatedAt), until(ttlSec)],
      )
    },
    async byId(id) {
      const r = await q('select user_id, body, version from tagifi_biz_applications where id = $1 and expires_at > $2', [id, new Date()])
      const row = r.rows[0]
      return row ? { userId: row.user_id as string, app: { value: row.body as BizApplication, rev: Number(row.version) } } : null
    },
    decide: (userId, prev, next, ttlSec) =>
      decideTx(userId, prev, next, ttlSec).catch((err: unknown) => {
        // another approval of the same wallet committed in between: rolled back, the caller reads again and retries
        if (isUniqueViolation(err)) return false
        throw err
      }),
    list: (limit) => bodies<BizApplication>('select body from tagifi_biz_applications where expires_at > $1 order by created_at desc limit $2', [new Date(), limit]),
    byApprovedWallet: (wallet) => first<BizApplication>('select body from tagifi_biz_applications where approved_wallet = $1 and expires_at > $2', [wallet, new Date()]),
  }

  function decideTx(userId: string, prev: Versioned<BizApplication>, next: BizApplication, ttlSec: number): Promise<boolean> {
    return tx(async (c) => {
      const now = new Date()
      const r = await c.query(
        `update tagifi_biz_applications set body = $3::jsonb, status = $4, approved_wallet = null, updated_at = $5, expires_at = $6, version = version + 1
         where user_id = $1 and version = $2 and expires_at > $7`,
        [userId, prev.rev, jsonParam(next), next.status, at(next.updatedAt), until(ttlSec, now.getTime()), now],
      )
      if (r.rowCount !== 1) return false
      if (next.status === 'approved') {
        // the newest approval is the business behind the wallet (unique index on approved_wallet)
        await c.query('update tagifi_biz_applications set approved_wallet = null where approved_wallet = $1 and user_id <> $2', [next.issuerWallet, userId])
        await c.query('update tagifi_biz_applications set approved_wallet = $1 where user_id = $2', [next.issuerWallet, userId])
      }
      return true
    })
  }

  return { kind: 'postgres', profiles, orders, biz }
}

/** Delete the rows past their retention; the number deleted. */
export async function purgeExpired(pool: DbPool, nowMs = Date.now()): Promise<number> {
  let n = 0
  for (const t of TABLES) n += (await pool.query(`delete from ${t} where expires_at <= $1`, [new Date(nowMs)])).rowCount ?? 0
  return n
}
