/**
 * The Postgres connection: one small node-postgres pool per process (per lambda instance on Vercel), through
 * Supabase's Supavisor pooler in transaction mode (POSTGRES_URL, port 6543). Transaction mode hands each transaction
 * to any server connection, so nothing here relies on session state: no SET (only SET LOCAL inside a transaction),
 * no named prepared statements (node-postgres's parameterised queries use the unnamed statement), no session locks
 * (pg_advisory_xact_lock only). Every query is parameterised.
 */
import { Pool, type PoolConfig } from 'pg'
import { e } from '../config.js'

/** What the repositories use of a pool: node-postgres's Pool, or pg-mem's (tests). */
export interface DbResult {
  rows: Record<string, unknown>[]
  rowCount: number | null
}
export interface DbClient {
  query(text: string, values?: unknown[]): Promise<DbResult>
  release(err?: Error | boolean): void
}
export interface DbPool {
  query(text: string, values?: unknown[]): Promise<DbResult>
  connect(): Promise<DbClient>
  end(): Promise<void>
}

/** Per-instance pool: a lambda serves one request at a time, so a few connections are plenty. */
export const POOL_MAX = 3
export const IDLE_TIMEOUT_MS = 10_000
export const CONNECT_TIMEOUT_MS = 5_000
/** Client-side limit on one query (node-postgres query_timeout). */
export const QUERY_TIMEOUT_MS = 8_000
/** Server-side limit inside each transaction (SET LOCAL statement_timeout). */
export const STATEMENT_TIMEOUT = '8s'

export const postgresUrl = (): string | undefined => e('POSTGRES_URL')

/** A config problem (bad POSTGRES_URL or POSTGRES_CA_PEM); never carries the value. */
export class DbConfigError extends Error {
  code = 'DB_CONFIG'
  constructor(what: string) {
    super(`Postgres is misconfigured: ${what}`)
  }
}

const SSL_PARAMS = ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'sslcrl', 'sslpassword', 'uselibpqcompat']

/**
 * Pool settings for a postgres:// URL.
 *
 * TLS: Supabase URLs carry sslmode=require. node-postgres reads sslmode=require as verify-full, and Supabase's server
 * certificate is signed by Supabase's own CA, which is not in Node's trust store, so the connection would fail. The
 * ssl* parameters are therefore dropped from the URL and TLS is set here:
 * - POSTGRES_CA_PEM set (Supabase dashboard > Database > SSL configuration, the PEM; "\n" escapes allowed): the
 *   certificate chain and host name are verified against it.
 * - otherwise: the connection is still encrypted, but the server certificate is not verified (rejectUnauthorized:
 *   false), as with libpq's sslmode=require. That protects against passive eavesdropping, not against an active
 *   man-in-the-middle on the network path, who could present any certificate. Set POSTGRES_CA_PEM to close that gap.
 * - sslmode=disable in the URL (a local Postgres): no TLS.
 */
export function poolConfig(url: string, caPem: string | undefined = e('POSTGRES_CA_PEM')): PoolConfig {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new DbConfigError('POSTGRES_URL is not a valid URL')
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') throw new DbConfigError('POSTGRES_URL must start with postgres://')
  const mode = u.searchParams.get('sslmode')
  for (const k of SSL_PARAMS) u.searchParams.delete(k)
  let ssl: PoolConfig['ssl']
  if (mode === 'disable') ssl = false
  else if (caPem) {
    const ca = caPem.replace(/\\n/g, '\n')
    if (!/-----BEGIN CERTIFICATE-----/.test(ca)) throw new DbConfigError('POSTGRES_CA_PEM is not a PEM certificate')
    ssl = { ca, rejectUnauthorized: true }
  } else ssl = { rejectUnauthorized: false }
  return {
    connectionString: u.toString(),
    ssl,
    max: POOL_MAX,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    // let a script or test process exit while connections idle
    allowExitOnIdle: true,
  }
}

/** A pool for `url`. Connections open on first use. */
export function createPool(url: string): DbPool {
  const pool = new Pool(poolConfig(url))
  // an idle connection dropped by the pooler must not crash the process; the next query opens a new one
  pool.on('error', (err) => console.warn(`postgres: idle connection closed (${dbErrorCode(err)})`))
  return pool as unknown as DbPool
}

/** A timeout of ours (withTimeout). */
export class DbTimeout extends Error {
  code = 'DB_TIMEOUT'
  constructor() {
    super('Postgres did not answer in time')
  }
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  const timer = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new DbTimeout()), ms)
  })
  return Promise.race([p, timer]).finally(() => clearTimeout(t))
}

const NETWORK = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EPIPE']

/**
 * A short code for a Postgres failure, safe to show (/api/health) and log: never a host, user or server message.
 * DB_ERROR is anything else (a query the server refused).
 */
export function dbErrorCode(err: unknown): string {
  const x = (err ?? {}) as { code?: unknown; message?: unknown }
  const c = typeof x.code === 'string' ? x.code : ''
  const m = typeof x.message === 'string' ? x.message : ''
  if (c === 'DB_CONFIG' || c === 'DB_TIMEOUT' || c === 'DB_MIGRATION') return c
  if (c === '28P01' || c === '28000' || /tenant or user not found|password authentication failed/i.test(m)) return 'DB_AUTH'
  if (c === '3D000') return 'DB_NOT_FOUND'
  if (c === '53300' || /too many clients|max client connections|MaxClients/i.test(m)) return 'DB_BUSY'
  if (c === '57014' || /timeout/i.test(m)) return 'DB_TIMEOUT'
  if (/^(SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_|CERT_|ERR_TLS|ERR_SSL)/.test(c) || /\b(ssl|tls|certificate)\b/i.test(m)) return 'DB_TLS'
  if (NETWORK.includes(c) || c.startsWith('08') || c.startsWith('57P') || /connection terminated|terminating connection|ECONNREFUSED/i.test(m)) return 'DB_UNREACHABLE'
  return 'DB_ERROR'
}

/** Postgres unique violation (a unique index or primary key). */
export const isUniqueViolation = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === '23505'
