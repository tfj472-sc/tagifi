/**
 * Where durable records live, chosen once per process: Supabase Postgres when POSTGRES_URL is set (pg.ts), else the
 * Redis-style Store with the keys used before (kv.ts: local dev, tests, sandbox, e2e). The rest of the server reads
 * and writes profiles, orders and business applications only through repos().
 */
import { kvRepos } from './kv.js'
import type { MigrateOptions } from './migrate.js'
import { pgRepos } from './pg.js'
import { createPool, DbConfigError, postgresUrl, type DbPool } from './pool.js'
import type { Repos } from './types.js'

export type { BizRepo, OrderLinkKind, OrderLinks, OrdersRepo, ProfilesRepo, Repos, Versioned } from './types.js'

interface Chosen {
  repos: Repos
  /** Postgres only: the pool (created on first use; throws DbConfigError for a bad POSTGRES_URL). */
  pool?: () => DbPool
  opts: MigrateOptions
}

let chosen: Chosen | undefined

function choose(): Chosen {
  const url = postgresUrl()
  if (!url) return { repos: kvRepos(), opts: {} }
  let pool: DbPool | undefined
  let bad: DbConfigError | undefined
  const get = (): DbPool => {
    if (bad) throw bad
    try {
      return (pool ??= createPool(url))
    } catch (err) {
      bad = err instanceof DbConfigError ? err : new DbConfigError('POSTGRES_URL could not be used')
      throw bad
    }
  }
  return { repos: pgRepos(get), pool: get, opts: {} }
}

/** The database in use for this process. */
export function currentDb(): Readonly<Chosen> {
  return (chosen ??= choose())
}

export const repos = (): Repos => currentDb().repos
export const dbKind = (): Repos['kind'] => currentDb().repos.kind

/**
 * Tests only: use the Postgres repositories on `pool` (a pg-mem Pool: pgMem skips what pg-mem lacks), or with null go
 * back to choosing from the environment.
 */
export function useDbForTests(pool: DbPool | null, opts: MigrateOptions = { pgMem: true }): void {
  chosen = pool ? { repos: pgRepos(() => pool, opts), pool: () => pool, opts } : undefined
  testHooks.forEach((h) => h())
}
const testHooks = new Set<() => void>()
/** Called when useDbForTests switches (the health cache resets). */
export const onDbSwitch = (h: () => void): void => void testHooks.add(h)
