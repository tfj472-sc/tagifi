/**
 * The Postgres schema, as idempotent migrations (create ... if not exists, add column if not exists), applied on a
 * cold start by migrate.ts. The SQL lives here because Vercel bundles no .sql files; app/db/migrations/NNN_<name>.sql
 * holds the same text for review and for the Supabase SQL editor (test/db-schema.test.ts checks they are identical).
 *
 * A later migration appends an entry here and a file there. Supabase grants new tables in `public` to its Data API
 * roles by default, so every new table also needs `enable row level security` and the anon/authenticated revokes.
 */

export interface Migration {
  version: number
  name: string
  sql: string
}

/** The version table, created before any migration runs (also the first statement of 001). */
export const SCHEMA_VERSION_DDL = `create table if not exists tagifi_schema_version (
  version integer primary key,
  name text not null,
  applied_at timestamptz not null default now()
)`

const INIT = `-- TagiFi durable records on Supabase Postgres: migration 001 (init).
-- The same text is embedded in app/api/_lib/db/schema.ts, which the API runs on a cold start; it is idempotent.
-- Each record is its JSON (body) plus the columns the server queries by. expires_at is the retention the Redis TTLs
-- gave (profiles 1 year from the last change, orders 14 days, business applications 2 years, rejected ones 90 days):
-- rows past it are never read and are purged.

${SCHEMA_VERSION_DDL};

-- Profiles (Account), by Privy user id. One wallet, one profile.
create table if not exists tagifi_profiles (
  user_id text primary key,
  wallet text not null,
  body jsonb not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  expires_at timestamptz not null
);
create unique index if not exists tagifi_profiles_wallet_key on tagifi_profiles (wallet);
create index if not exists tagifi_profiles_expires_at_idx on tagifi_profiles (expires_at);

-- Business (issuer) applications, one per user. approved_wallet is the issuer wallet while the application is
-- approved: one approved business per wallet (the public "KYB verified" badge).
create table if not exists tagifi_biz_applications (
  user_id text primary key,
  id text not null,
  issuer_wallet text not null,
  status text not null,
  approved_wallet text,
  body jsonb not null,
  version integer not null default 1,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  expires_at timestamptz not null
);
create unique index if not exists tagifi_biz_applications_id_key on tagifi_biz_applications (id);
create unique index if not exists tagifi_biz_applications_approved_wallet_key on tagifi_biz_applications (approved_wallet);
create index if not exists tagifi_biz_applications_created_at_idx on tagifi_biz_applications (created_at desc);
create index if not exists tagifi_biz_applications_status_idx on tagifi_biz_applications (status);
create index if not exists tagifi_biz_applications_expires_at_idx on tagifi_biz_applications (expires_at);

-- Marketplace orders. version: every change is a compare-and-set on it.
create table if not exists tagifi_orders (
  id text primary key,
  item text not null,
  sale text not null,
  buyer text not null,
  buyer_user_id text not null,
  seller text not null,
  state text not null,
  body jsonb not null,
  version integer not null default 1,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  expires_at timestamptz not null
);
create index if not exists tagifi_orders_buyer_user_id_idx on tagifi_orders (buyer_user_id, created_at desc);
create index if not exists tagifi_orders_seller_idx on tagifi_orders (seller, created_at desc);
create index if not exists tagifi_orders_buyer_idx on tagifi_orders (buyer);
create index if not exists tagifi_orders_item_idx on tagifi_orders (item);
create index if not exists tagifi_orders_sale_idx on tagifi_orders (sale);
create index if not exists tagifi_orders_state_idx on tagifi_orders (state);
create index if not exists tagifi_orders_updated_at_idx on tagifi_orders (updated_at);
create index if not exists tagifi_orders_expires_at_idx on tagifi_orders (expires_at);

-- Pointers to an order: the item lock (one active order per item), the sale index, the courier link (sha-256 prefix
-- of its token) and the courier service's delivery ref.
create table if not exists tagifi_order_links (
  kind text not null,
  ref text not null,
  order_id text not null,
  expires_at timestamptz not null,
  primary key (kind, ref)
);
create index if not exists tagifi_order_links_order_id_idx on tagifi_order_links (order_id);
create index if not exists tagifi_order_links_expires_at_idx on tagifi_order_links (expires_at);

-- Supabase's Data API (PostgREST, with the public anon / publishable key) must reach none of this: row level security
-- on with no policies, and no grants for its roles. The API connects as the pooler's postgres role (the owner).
alter table tagifi_schema_version enable row level security;
alter table tagifi_profiles enable row level security;
alter table tagifi_biz_applications enable row level security;
alter table tagifi_orders enable row level security;
alter table tagifi_order_links enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table tagifi_schema_version from anon;
    revoke all on table tagifi_profiles from anon;
    revoke all on table tagifi_biz_applications from anon;
    revoke all on table tagifi_orders from anon;
    revoke all on table tagifi_order_links from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table tagifi_schema_version from authenticated;
    revoke all on table tagifi_profiles from authenticated;
    revoke all on table tagifi_biz_applications from authenticated;
    revoke all on table tagifi_orders from authenticated;
    revoke all on table tagifi_order_links from authenticated;
  end if;
end
$$;
`

export const MIGRATIONS: readonly Migration[] = [{ version: 1, name: 'init', sql: INIT }]
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version

/** The tables the API keeps (purge and the migration copy go through them). */
export const TABLES = ['tagifi_profiles', 'tagifi_biz_applications', 'tagifi_orders', 'tagifi_order_links'] as const

/**
 * The statements of a migration: split on `;` outside quotes, dollar-quoted bodies ($$ ... $$) and comments, with
 * the -- comments dropped.
 */
export function splitSql(sql: string): string[] {
  const out: string[] = []
  let cur = ''
  let i = 0
  const push = () => {
    const s = cur.trim()
    if (s) out.push(s)
    cur = ''
  }
  while (i < sql.length) {
    const c = sql[i]
    if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i)
      i = nl < 0 ? sql.length : nl
      continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < sql.length && !(sql[j] === c && sql[j + 1] !== c)) j += sql[j] === c ? 2 : 1
      cur += sql.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0]
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length)
        const stop = end < 0 ? sql.length : end + tag.length
        cur += sql.slice(i, stop)
        i = stop
        continue
      }
    }
    if (c === ';') {
      push()
      i++
      continue
    }
    cur += c
    i++
  }
  push()
  return out
}

/** Row level security, grants and DO blocks: pg-mem (the tests' Postgres) has none of them. */
export const isSecurityStatement = (stmt: string): boolean => /^(do\b|grant\b|revoke\b|alter\s+table\s+\S+\s+(enable|force)\s+row\s+level\s+security)/i.test(stmt.trim())
