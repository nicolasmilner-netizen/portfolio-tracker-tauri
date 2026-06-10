-- Portfolio Tracker — Supabase schema.
-- Run this once in your Supabase project: SQL Editor → New query → paste → Run.
-- It creates the synced tables, row-level security (so only you can see your
-- data), and enables realtime. Market data (quotes/prices/FX) is NOT synced —
-- each device fetches that itself.

-- ---------------------------------------------------------------------------
-- Tables (mirror the local SQLite tables, plus user_id + updated_at)
-- ---------------------------------------------------------------------------
create table if not exists portfolios (
  id                      uuid primary key,
  user_id                 uuid not null references auth.users(id) on delete cascade,
  name                    text not null,
  reporting_currency_code text not null default 'AUD',
  is_archived             boolean not null default false,
  sort_order              integer not null default 0,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

create table if not exists instruments (
  id                   text not null,
  user_id              uuid not null references auth.users(id) on delete cascade,
  symbol               text not null,
  name                 text,
  asset_class          text not null,
  exchange_mic         text,
  native_currency_code text not null,
  yahoo_symbol         text,
  coingecko_id         text,
  lot_size             numeric,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists positions (
  id            uuid primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  portfolio_id  uuid not null references portfolios(id) on delete cascade,
  instrument_id text not null,
  direction     text not null,
  status        text not null,
  cost_method   text not null default 'average',
  stop_price    numeric,
  tp1_price     numeric,
  tp1_qty_pct   numeric,
  tp2_price     numeric,
  tp2_qty_pct   numeric,
  opened_at     timestamptz,
  closed_at     timestamptz,
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists transactions (
  id                  uuid primary key,
  user_id             uuid not null references auth.users(id) on delete cascade,
  position_id         uuid not null references positions(id) on delete cascade,
  portfolio_id        uuid not null,
  side                text not null,
  quantity            numeric not null,
  price               numeric not null,
  fee                 numeric not null default 0,
  fee_currency_code   text,
  trade_currency_code text not null,
  executed_at         timestamptz not null,
  fx_rate_to_aud      numeric,
  external_ref        text,
  content_hash        text,
  note                text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Row-level security: each row is visible/writable only by its owner
-- ---------------------------------------------------------------------------
alter table portfolios   enable row level security;
alter table instruments  enable row level security;
alter table positions    enable row level security;
alter table transactions enable row level security;

create policy "own portfolios"   on portfolios   for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own instruments"  on instruments  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own positions"    on positions    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own transactions" on transactions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Realtime (so other devices get changes pushed live)
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table portfolios;
alter publication supabase_realtime add table instruments;
alter publication supabase_realtime add table positions;
alter publication supabase_realtime add table transactions;
