// The Postgres schema and connection (app/api/_lib/db): the embedded DDL is the reviewed .sql file, every table has
// row level security with no policies and no grants for Supabase's Data API roles, the migration runner (advisory
// lock, version table, idempotent; pg-mem for the parts it supports), TLS settings for Supabase URLs, error codes that
// never leak configuration, and the db block of /api/health.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { callHandler, pgMemPool } from './_support.js'

process.env.HALISI_OFFLINE = '1'
for (const k of ['POSTGRES_URL', 'POSTGRES_CA_PEM', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'VERCEL', 'NODE_ENV']) delete process.env[k]

const schema = await import('../api/_lib/db/schema.js')
const { migrate, ensureSchema, MIGRATION_LOCK_KEY } = await import('../api/_lib/db/migrate.js')
const pool = await import('../api/_lib/db/pool.js')
const db = await import('../api/_lib/db/index.js')
const { purgeExpired, jsonParam } = await import('../api/_lib/db/pg.js')
const { default: health } = await import('../api/health.js')
type DbPool = import('../api/_lib/db/pool.js').DbPool

const sqlFile = (name: string) => readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), 'utf8')
const INIT = schema.MIGRATIONS[0].sql
const tables = [...INIT.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1])

test('the embedded migrations are the files in app/db/migrations, in order', () => {
  const files = readdirSync(new URL('../db/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()
  assert.deepEqual(files, schema.MIGRATIONS.map((m) => `${String(m.version).padStart(3, '0')}_${m.name}.sql`))
  for (const [i, f] of files.entries()) assert.equal(schema.MIGRATIONS[i].sql, sqlFile(f), `${f} differs from app/api/_lib/db/schema.ts`)
  assert.deepEqual(schema.MIGRATIONS.map((m) => m.version), schema.MIGRATIONS.map((_, i) => i + 1))
  assert.equal(schema.SCHEMA_VERSION, schema.MIGRATIONS.length)
  assert.ok(INIT.includes(`${schema.SCHEMA_VERSION_DDL};`), 'the version table is part of 001')
})

test('every table: row level security on, no policies, no grants, all privileges revoked from anon and authenticated', () => {
  assert.deepEqual(tables.sort(), ['tagifi_biz_applications', 'tagifi_order_links', 'tagifi_orders', 'tagifi_profiles', 'tagifi_schema_version'])
  assert.deepEqual([...schema.TABLES].sort(), tables.filter((t) => t !== 'tagifi_schema_version'))
  const all = schema.MIGRATIONS.map((m) => m.sql).join('\n')
  for (const t of tables) {
    assert.match(all, new RegExp(`^alter table ${t} enable row level security;$`, 'm'), `${t}: row level security`)
    for (const role of ['anon', 'authenticated']) assert.match(all, new RegExp(`^\\s*revoke all on table ${t} from ${role};$`, 'm'), `${t}: revoke from ${role}`)
  }
  assert.doesNotMatch(all, /\bcreate policy\b/i, 'no policies: nothing is readable through the Data API')
  assert.doesNotMatch(all, /\bgrant\b/i, 'no grants')
  assert.doesNotMatch(all, /\b(serial|bigserial|create sequence)\b/i, 'no sequences (Supabase grants sequences to its API roles too)')
  // the revokes only run where the roles exist (a plain Postgres has no anon role)
  assert.match(all, /if exists \(select 1 from pg_roles where rolname = 'anon'\) then/)
  assert.match(all, /if exists \(select 1 from pg_roles where rolname = 'authenticated'\) then/)
})

test('splitSql: statements on ;, comments dropped, a $$ body and quoted ; kept whole; pg-mem skips only the security statements', () => {
  const stmts = schema.splitSql(INIT)
  assert.ok(stmts.every((s) => !s.startsWith('--') && !/;\s*$/.test(s)))
  const doBlock = stmts.filter((s) => s.startsWith('do $$'))
  assert.equal(doBlock.length, 1)
  assert.match(doBlock[0], /revoke all on table tagifi_orders from anon;[\s\S]*end\n\$\$$/)
  assert.deepEqual(schema.splitSql("select 'a;b'; -- c;d\nselect \"x;y\", 'it''s; fine'; do $q$ begin; end $q$;"), ["select 'a;b'", 'select "x;y", \'it\'\'s; fine\'', 'do $q$ begin; end $q$'])
  const skipped = stmts.filter(schema.isSecurityStatement)
  assert.equal(skipped.length, tables.length + 1, 'one RLS statement per table and the revoke block')
  assert.ok(stmts.filter((s) => !schema.isSecurityStatement(s)).every((s) => /^create (table|unique index|index) if not exists /.test(s)))
})

test('migrate (as on Supabase): one transaction with SET LOCAL statement_timeout and pg_advisory_xact_lock, every statement, the version recorded', async () => {
  const log: Array<[string, unknown[] | undefined]> = []
  let released = 0
  const fake = {
    async query(text: string) {
      log.push([`pool: ${text}`, undefined])
      throw Object.assign(new Error('relation "tagifi_schema_version" does not exist'), { code: '42P01' })
    },
    async connect() {
      return {
        async query(text: string, values?: unknown[]) {
          log.push([text, values])
          return { rows: /max\(version\)/.test(text) ? [{ v: 0 }] : [], rowCount: 0 }
        },
        release: () => void released++,
      }
    },
    async end() {},
  } as DbPool
  assert.equal(await migrate(fake), schema.SCHEMA_VERSION)
  const texts = log.map(([t]) => t)
  assert.match(texts[0], /^pool: select coalesce\(max\(version\), 0\)/, 'a warm database costs this one query')
  assert.deepEqual(texts.slice(1, 4), ['begin', "set local statement_timeout = '20s'", 'select pg_advisory_xact_lock($1)'])
  assert.deepEqual(log[3][1], [MIGRATION_LOCK_KEY])
  assert.equal(texts[4], schema.SCHEMA_VERSION_DDL)
  const body = schema.splitSql(INIT)
  assert.deepEqual(texts.slice(6, 6 + body.length), body, 'all statements, the security ones included')
  assert.deepEqual(log[6 + body.length], ['insert into tagifi_schema_version (version, name) values ($1, $2)', [1, 'init']])
  assert.equal(texts.at(-1), 'commit')
  assert.equal(released, 1)
  assert.ok(log.every(([t]) => !/^\s*set (?!local)/i.test(t)), 'no session-level SET (transaction pooler)')
})

test('migrate on pg-mem: tables created, version 1, idempotent; ensureSchema runs once per pool', async () => {
  const p = await pgMemPool()
  assert.equal(await migrate(p, { pgMem: true }), 1)
  for (const t of tables) assert.equal((await p.query(`select count(*)::int as n from ${t}`)).rows[0].n, t === 'tagifi_schema_version' ? 1 : 0, t)
  // the DDL is idempotent: running every statement again on the existing schema changes nothing
  await p.query('delete from tagifi_schema_version')
  assert.equal(await migrate(p, { pgMem: true }), 1)
  assert.deepEqual((await p.query('select version, name from tagifi_schema_version')).rows, [{ version: 1, name: 'init' }])
  // a warm database: only the version check
  let n = 0
  const counting = { query: (t: string, v?: unknown[]) => (n++, p.query(t, v)), connect: () => p.connect(), end: () => p.end() } as DbPool
  assert.equal(await ensureSchema(counting, { pgMem: true }), 1)
  assert.equal(await ensureSchema(counting, { pgMem: true }), 1)
  assert.equal(n, 1)
  // retention: purge deletes what expired
  await p.query("insert into tagifi_order_links (kind, ref, order_id, expires_at) values ('item', 'a', 'ord_a', $1), ('item', 'b', 'ord_b', $2)", [new Date(Date.now() - 1000), new Date(Date.now() + 60_000)])
  assert.equal(await purgeExpired(p), 1)
  assert.deepEqual((await p.query('select ref from tagifi_order_links')).rows, [{ ref: 'b' }])
})

test('Supabase URLs: sslmode dropped (node-postgres would verify against a CA it lacks), TLS kept; POSTGRES_CA_PEM verifies; a small pool', () => {
  const url = 'postgres://postgres.abcdefghij:s3cr%40t@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x&sslrootcert=x.pem'
  const c = pool.poolConfig(url, undefined)
  const u = new URL(c.connectionString!)
  assert.deepEqual([u.searchParams.get('sslmode'), u.searchParams.get('sslrootcert'), u.searchParams.get('supa'), u.port, u.password], [null, null, 'base-pooler.x', '6543', 's3cr%40t'])
  assert.deepEqual(c.ssl, { rejectUnauthorized: false })
  assert.deepEqual([c.max, c.idleTimeoutMillis, c.connectionTimeoutMillis, c.query_timeout], [3, 10_000, 5_000, 8_000])
  assert.ok(!('statement_timeout' in c) && !('application_name' in c), 'no startup parameters the transaction pooler might refuse')
  const pem = '-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----'
  assert.deepEqual(pool.poolConfig(url, pem).ssl, { ca: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----', rejectUnauthorized: true })
  assert.equal(pool.poolConfig('postgresql://u:p@localhost:5432/x?sslmode=disable', undefined).ssl, false)
  for (const [bad, ca] of [['not a url', undefined], ['https://u:p@h/x', undefined], [url, 'not a pem']] as const) {
    assert.throws(
      () => pool.poolConfig(bad, ca),
      (e: Error & { code?: string }) => e.code === 'DB_CONFIG' && !e.message.includes('pooler') && !e.message.includes('s3cr') && !e.message.includes(bad),
    )
  }
})

test('dbErrorCode: short codes only, never the server message, host or user', () => {
  const host = 'aws-0-eu-central-1.pooler.supabase.com'
  const cases: Array<[unknown, string]> = [
    [Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }), 'DB_UNREACHABLE'],
    [Object.assign(new Error(`connect ECONNREFUSED 10.0.0.1:6543`), { code: 'ECONNREFUSED' }), 'DB_UNREACHABLE'],
    [new Error('Connection terminated unexpectedly'), 'DB_UNREACHABLE'],
    [new Error('timeout exceeded when trying to connect'), 'DB_TIMEOUT'],
    [new Error('Query read timeout'), 'DB_TIMEOUT'],
    [new pool.DbTimeout(), 'DB_TIMEOUT'],
    [Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), 'DB_TIMEOUT'],
    [Object.assign(new Error('password authentication failed for user "postgres.abc"'), { code: '28P01' }), 'DB_AUTH'],
    [Object.assign(new Error('Tenant or user not found'), { code: 'XX000' }), 'DB_AUTH'],
    [Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }), 'DB_TLS'],
    [Object.assign(new Error('database "x" does not exist'), { code: '3D000' }), 'DB_NOT_FOUND'],
    [Object.assign(new Error('Max client connections reached'), { code: 'XX000' }), 'DB_BUSY'],
    [Object.assign(new Error('x'), { code: 'DB_MIGRATION' }), 'DB_MIGRATION'],
    [Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }), 'DB_ERROR'],
    [null, 'DB_ERROR'],
  ]
  for (const [err, want] of cases) assert.equal(pool.dbErrorCode(err), want, String((err as Error | null)?.message))
  assert.equal(jsonParam({ a: 'x\u0000y', b: ['\u0000'], c: 'back\\u0000slash' }), '{"a":"xy","b":[""],"c":"back\\\\u0000slash"}', 'NUL (refused by jsonb) dropped; text that only looks like it kept')
})

test('/api/health: db kind kv without POSTGRES_URL; postgres ok with latency and schema version; a failure is a code and a problem, cached briefly', async () => {
  const kv = await callHandler(health, { url: '/api/health' })
  assert.deepEqual(kv.json.db, { kind: 'kv', ok: true })
  assert.ok(!(kv.json.problems as string[]).some((p) => /Postgres/.test(p)))

  const p = await pgMemPool()
  db.useDbForTests(p)
  try {
    const ok = await callHandler(health, { url: '/api/health' })
    const d = ok.json.db as { kind: string; ok: boolean; latencyMs: number; schemaVersion: number; code?: string }
    assert.deepEqual([d.kind, d.ok, d.schemaVersion, d.code, typeof d.latencyMs], ['postgres', true, 1, undefined, 'number'])
    assert.ok(!(ok.json.problems as string[]).some((x) => /Postgres/.test(x)))

    // unreachable: the error names a host; /api/health shows only its code
    const host = 'aws-0-eu-central-1.pooler.supabase.com'
    let calls = 0
    const down = {
      async query() {
        calls++
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host} user postgres.abcdef`), { code: 'ENOTFOUND' })
      },
      connect: async () => {
        throw new Error('no')
      },
      end: async () => {},
    } as unknown as DbPool
    db.useDbForTests(down)
    const bad = await callHandler(health, { url: '/api/health' })
    assert.equal(bad.status, 200)
    assert.deepEqual(bad.json.db, { kind: 'postgres', ok: false, code: 'DB_UNREACHABLE' })
    assert.ok((bad.json.problems as string[]).includes('Postgres (POSTGRES_URL) is set but not usable (DB_UNREACHABLE)'))
    assert.ok(!bad.text.includes(host) && !bad.text.includes('postgres.abcdef') && !bad.text.includes('getaddrinfo'))
    await callHandler(health, { url: '/api/health' })
    assert.equal(calls, 1, 'cached per instance')

    // a hung database: the 2 s ping limit
    db.useDbForTests({ query: () => new Promise(() => undefined), connect: () => new Promise(() => undefined), end: async () => {} } as unknown as DbPool)
    const t0 = Date.now()
    const slow = await callHandler(health, { url: '/api/health' })
    assert.deepEqual([(slow.json.db as { code: string }).code, Date.now() - t0 < 4000], ['DB_TIMEOUT', true])
  } finally {
    db.useDbForTests(null)
  }
  assert.equal(db.dbKind(), 'kv')
})

test('a bad POSTGRES_URL: requests answer 503 (no URL in it), /api/health says DB_CONFIG', async () => {
  process.env.POSTGRES_URL = 'definitely not a url with a s3cret'
  db.useDbForTests(null)
  try {
    assert.equal(db.dbKind(), 'postgres')
    const h = await callHandler(health, { url: '/api/health' })
    assert.deepEqual(h.json.db, { kind: 'postgres', ok: false, code: 'DB_CONFIG' })
    assert.ok(!h.text.includes('s3cret'))
    await assert.rejects(db.repos().profiles.get('did:privy:x'), (e: { status?: number; code?: string; message: string }) => e.status === 503 && e.code === 'MISCONFIGURED' && !e.message.includes('s3cret'))
  } finally {
    delete process.env.POSTGRES_URL
    db.useDbForTests(null)
  }
})
