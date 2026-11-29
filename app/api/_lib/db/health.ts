/**
 * The database part of /api/health: which repositories this instance uses and, for Postgres, whether it answers (a
 * `select 1` within 2 s) and its schema version (the cold-start migration runs here if this instance has not run it
 * yet). Cached per instance: 30 s when fine, 5 s after a failure.
 * Only a short code describes a failure: never a host, user, URL or server message.
 */
import type { HealthResponse } from '../../../shared/api-contract.js'
import { currentDb, onDbSwitch } from './index.js'
import { ensureSchema, type MigrateOptions } from './migrate.js'
import { dbErrorCode, withTimeout, type DbPool } from './pool.js'

export type DbHealth = HealthResponse['db']

export const PING_TIMEOUT_MS = 2_000
/** The first check of an instance may run the migration first. */
export const MIGRATE_TIMEOUT_MS = 8_000
export const HEALTH_CACHE_MS = 30_000
export const HEALTH_FAIL_CACHE_MS = 5_000

let cache: { at: number; ttl: number; v: DbHealth } | undefined
onDbSwitch(() => {
  cache = undefined
})

export async function dbHealth(): Promise<DbHealth> {
  const db = currentDb()
  if (!db.pool) return { kind: 'kv', ok: true }
  if (cache && Date.now() - cache.at < cache.ttl) return cache.v
  const v = await check(db.pool, db.opts)
  cache = { at: Date.now(), ttl: v.ok ? HEALTH_CACHE_MS : HEALTH_FAIL_CACHE_MS, v }
  return v
}

async function check(getPool: () => DbPool, opts: MigrateOptions): Promise<DbHealth> {
  let latencyMs: number | undefined
  try {
    const pool = getPool()
    const t0 = performance.now()
    await withTimeout(pool.query('select 1', []), PING_TIMEOUT_MS)
    latencyMs = Math.round(performance.now() - t0)
    const schemaVersion = await withTimeout(ensureSchema(pool, opts), MIGRATE_TIMEOUT_MS)
    return { kind: 'postgres', ok: true, latencyMs, schemaVersion }
  } catch (err) {
    return { kind: 'postgres', ok: false, ...(latencyMs !== undefined ? { latencyMs } : {}), code: dbErrorCode(err) }
  }
}
