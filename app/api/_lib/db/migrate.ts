/**
 * Applies schema.ts on a cold start: once per process (a memoised promise per pool), inside one transaction holding
 * pg_advisory_xact_lock, so instances starting together do not race on the DDL; tagifi_schema_version records what
 * ran. A warm database costs one query (the version check).
 */
import { MIGRATIONS, SCHEMA_VERSION, SCHEMA_VERSION_DDL, isSecurityStatement, splitSql } from './schema.js'
import { dbErrorCode, type DbPool } from './pool.js'

export interface MigrateOptions {
  /**
   * pg-mem (tests) has no advisory locks, SET LOCAL timeouts, row level security, grants or DO blocks: skip those.
   * Never set it for a real database (test/db-schema.test.ts checks the skipped statements in the DDL text instead).
   */
  pgMem?: boolean
}

/** pg_advisory_xact_lock key of the TagiFi schema. */
export const MIGRATION_LOCK_KEY = 74_310_001

const currentVersion = async (q: { query: DbPool['query'] }): Promise<number> => Number((await q.query('select coalesce(max(version), 0) as v from tagifi_schema_version')).rows[0]?.v ?? 0)

/** Run the migrations the database has not seen; the schema version afterwards. */
export async function migrate(pool: DbPool, o: MigrateOptions = {}): Promise<number> {
  try {
    const v = await currentVersion(pool)
    if (v >= SCHEMA_VERSION) return v
  } catch {
    /* no version table yet */
  }
  const c = await pool.connect()
  let broken: Error | undefined
  try {
    await c.query('begin')
    if (!o.pgMem) {
      await c.query("set local statement_timeout = '20s'")
      await c.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY])
    }
    await c.query(SCHEMA_VERSION_DDL)
    const from = await currentVersion(c)
    for (const m of MIGRATIONS) {
      if (m.version <= from) continue
      for (const stmt of splitSql(m.sql)) if (!(o.pgMem && isSecurityStatement(stmt))) await c.query(stmt)
      await c.query('insert into tagifi_schema_version (version, name) values ($1, $2)', [m.version, m.name])
    }
    await c.query('commit')
    return Math.max(from, SCHEMA_VERSION)
  } catch (err) {
    await c.query('rollback').catch((e: Error) => {
      broken = e
    })
    // a statement the server refused is a migration problem; a lost connection or a timeout keeps its own code
    throw dbErrorCode(err) === 'DB_ERROR' ? Object.assign(new Error('Postgres migration failed'), { code: 'DB_MIGRATION', cause: err }) : err
  } finally {
    c.release(broken)
  }
}

const ready = new WeakMap<DbPool, Promise<number>>()

/** migrate() once per pool; a failure is retried by the next call. */
export function ensureSchema(pool: DbPool, o: MigrateOptions = {}): Promise<number> {
  let p = ready.get(pool)
  if (!p) {
    p = migrate(pool, o).catch((err: unknown) => {
      ready.delete(pool)
      throw err
    })
    ready.set(pool, p)
  }
  return p
}
