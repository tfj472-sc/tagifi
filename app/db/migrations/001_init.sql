-- TagiFi durable records on Supabase Postgres: migration 001 (init).
-- The same text is embedded in app/api/_lib/db/schema.ts, which the API runs on a cold start; it is idempotent.
-- Each record is its JSON (body) plus the columns the server queries by. expires_at is the retention the Redis TTLs
-- gave (profiles 1 year from the last change, orders 14 days, business applications 2 years, rejected ones 90 days):
-- rows past it are never read and are purged.

create table if not exists tagifi_schema_version (
  version integer primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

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
