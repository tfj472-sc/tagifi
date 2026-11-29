/**
 * One-off copy of TagiFi's durable records (profiles, business applications, orders and their links) from the Upstash
 * Redis store into Supabase Postgres, for the switch to POSTGRES_URL. Ephemeral keys (rate limits, tap counters,
 * nonces, simulator state, caches) are not copied: they stay in Redis.
 *
 *   cd app && pnpm exec tsx ../scripts/migrate-kv-to-postgres.ts            # dry run: reads Redis, writes nothing
 *   cd app && pnpm exec tsx ../scripts/migrate-kv-to-postgres.ts --apply    # migrates the schema, then copies
 *
 * Env (export them in the shell for the run; never commit them):
 *   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL / KV_REST_API_TOKEN)
 *   POSTGRES_URL (only with --apply; the pooled Supabase URL works), optional POSTGRES_CA_PEM (see app/.env.example)
 *
 * Idempotent: a record is written only when Postgres lacks it or holds an older version, so running it again (or
 * after the API has started writing to Postgres) overwrites nothing newer. Remaining TTLs carry over as expires_at.
 * Prints counts only: no ids, names, phones or wallets. Redis is only read (SCAN, GET, PTTL).
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CopyReport, KvSource } from '../app/api/_lib/db/copy.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// the app's modules are ESM (app/package.json); this script runs as CommonJS, like the other scripts
const appModule = <T>(f: string): Promise<T> => import(pathToFileURL(path.join(root, 'app/api/_lib/db', f)).href) as Promise<T>

const args = new Set(process.argv.slice(2))
const apply = args.has('--apply')
for (const a of args) if (a !== '--apply') throw new Error(`Unknown argument ${a}. Use --apply to write, or nothing for a dry run.`)

const env = (k: string) => (process.env[k] ? process.env[k] : undefined)
const redisUrl = env('UPSTASH_REDIS_REST_URL') ?? env('KV_REST_API_URL')
const redisToken = env('UPSTASH_REDIS_REST_TOKEN') ?? env('KV_REST_API_TOKEN')
if (!redisUrl || !redisToken) throw new Error('Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_URL and KV_REST_API_TOKEN)')
const pgUrl = env('POSTGRES_URL')
if (apply && !pgUrl) throw new Error('--apply needs POSTGRES_URL')

/** One Upstash REST command (read-only commands only). */
async function redis(cmd: Array<string | number>): Promise<unknown> {
  if (!['SCAN', 'GET', 'PTTL'].includes(String(cmd[0]))) throw new Error('read-only')
  const r = await fetch(redisUrl!, {
    method: 'POST',
    headers: { Authorization: `Bearer ${redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd.map(String)),
    signal: AbortSignal.timeout(15_000),
  })
  const j = (await r.json().catch(() => ({}))) as { result?: unknown; error?: string }
  if (!r.ok || j.error) throw new Error(`Upstash ${String(cmd[0])} failed (HTTP ${r.status})`)
  return j.result
}

const source: KvSource = {
  async *keys(pattern) {
    let cursor = '0'
    do {
      const [next, batch] = (await redis(['SCAN', cursor, 'MATCH', pattern, 'COUNT', 500])) as [string, string[]]
      for (const k of batch) yield k
      cursor = String(next)
    } while (cursor !== '0')
  },
  async get(key) {
    const v = await redis(['GET', key])
    if (typeof v !== 'string') return null
    try {
      return JSON.parse(v) as unknown
    } catch {
      return undefined // not JSON: counted as invalid
    }
  },
  async pttl(key) {
    const ms = Number(await redis(['PTTL', key]))
    return ms === -2 ? undefined : ms === -1 ? null : ms
  },
}

function print(report: CopyReport) {
  const cols = ['found', 'valid', 'invalid', 'expired', 'written', 'kept', 'conflicts', 'failed'] as const
  console.log(['kind'.padEnd(18), ...cols.map((c) => c.padStart(10))].join(''))
  for (const [kind, c] of Object.entries(report)) console.log([kind.padEnd(18), ...cols.map((k) => String(c[k]).padStart(10))].join(''))
}

async function main() {
  const { copyKvToPostgres } = await appModule<typeof import('../app/api/_lib/db/copy.js')>('copy.ts')
  const { createPool, dbErrorCode } = await appModule<typeof import('../app/api/_lib/db/pool.js')>('pool.ts')
  const pool = apply ? createPool(pgUrl!) : null
  try {
    console.log(apply ? 'Copying durable records from Redis to Postgres (--apply)...' : 'Dry run: reading Redis only, nothing is written. Use --apply to copy.')
    const report = await copyKvToPostgres(source, pool, { apply })
    print(report)
    if (!apply) console.log('valid = what --apply would consider; it writes those that Postgres lacks or holds older.')
    const conflicts = Object.values(report).reduce((n, c) => n + c.conflicts, 0)
    if (conflicts) console.log(`${conflicts} record(s) were refused by a unique index (a wallet held by another profile). Check them by hand.`)
    for (const [kind, c] of Object.entries(report))
      if (c.failed) {
        console.log(`${c.failed} ${kind} record(s) were refused by Postgres and skipped (SQLSTATE ${Object.entries(c.failedCodes).map(([k, n]) => `${k} x${n}`).join(', ')}).`)
        process.exitCode = 1
      }
  } catch (err) {
    // a code, not the driver's message (which names the host)
    const sqlState = (err as { code?: unknown }).code
    console.error(/^Upstash|^--apply|read-only/.test((err as Error).message) ? (err as Error).message : `Failed: ${dbErrorCode(err)}${typeof sqlState === 'string' ? ` (${sqlState})` : ''}`)
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}

main()
