-- Portfolio Tracker — M8 shared portfolios (additive).
-- Run this ONCE in your Supabase project (SQL Editor → New query → paste → Run),
-- AFTER the base schema.sql. It is idempotent — safe to re-run.
--
-- What it does:
--   • adds portfolio_members (who belongs to a shared book) + portfolio_invites
--     (single-use join codes)
--   • switches portfolios / positions / transactions RLS from "you own the row"
--     to "you can access the portfolio" (owner OR member) — solo portfolios still
--     work via the owner half, so nothing existing breaks
--   • adds two SECURITY DEFINER RPCs: create_invite() / redeem_invite()
--   • wires realtime for membership changes
--
-- Membership is granted ONLY through redeem_invite() — there is no direct INSERT
-- policy on portfolio_members, so a code is the only way in.

-- ---------------------------------------------------------------------------
-- New tables
-- ---------------------------------------------------------------------------
create table if not exists public.portfolio_members (
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null default 'editor',   -- 'owner' | 'editor'
  email        text,                             -- denormalized for the member list
  joined_at    timestamptz not null default now(),
  primary key (portfolio_id, user_id)
);
create index if not exists ix_members_portfolio on public.portfolio_members (portfolio_id);

create table if not exists public.portfolio_invites (
  code         text primary key,                 -- 8-char single-use code
  portfolio_id uuid not null references public.portfolios(id) on delete cascade,
  created_by   uuid not null references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  redeemed_by  uuid references auth.users(id),    -- null until consumed
  redeemed_at  timestamptz
);
create index if not exists ix_invites_portfolio on public.portfolio_invites (portfolio_id);

-- ---------------------------------------------------------------------------
-- Access helper. SECURITY DEFINER so it bypasses RLS internally — this is what
-- prevents infinite recursion when membership-based policies reference members.
-- ---------------------------------------------------------------------------
create or replace function public.can_access_portfolio(pid uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.portfolios p
    where p.id = pid and p.user_id = auth.uid()
  ) or exists (
    select 1 from public.portfolio_members m
    where m.portfolio_id = pid and m.user_id = auth.uid()
  );
$$;
grant execute on function public.can_access_portfolio(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- RLS — switch the shared tables to portfolio-access. Drop the old owner-only
-- policies from the base schema first.
-- ---------------------------------------------------------------------------
alter table public.portfolio_members  enable row level security;
alter table public.portfolio_invites  enable row level security;

-- portfolios: anyone with access can read; only the OWNER can insert/update/delete
-- the portfolio row (members add trades, not rename/delete the book).
drop policy if exists "own portfolios"    on public.portfolios;
drop policy if exists "read portfolios"   on public.portfolios;
drop policy if exists "insert portfolios" on public.portfolios;
drop policy if exists "update portfolios" on public.portfolios;
drop policy if exists "delete portfolios" on public.portfolios;
create policy "read portfolios"   on public.portfolios for select using (can_access_portfolio(id));
create policy "insert portfolios" on public.portfolios for insert with check (auth.uid() = user_id);
create policy "update portfolios" on public.portfolios for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "delete portfolios" on public.portfolios for delete using (auth.uid() = user_id);

-- positions + transactions: any member (or owner) can read AND write (full
-- collaborators — add/edit/delete trades).
drop policy if exists "own positions"    on public.positions;
drop policy if exists "access positions" on public.positions;
create policy "access positions" on public.positions
  for all using (can_access_portfolio(portfolio_id)) with check (can_access_portfolio(portfolio_id));

drop policy if exists "own transactions"    on public.transactions;
drop policy if exists "access transactions" on public.transactions;
create policy "access transactions" on public.transactions
  for all using (can_access_portfolio(portfolio_id)) with check (can_access_portfolio(portfolio_id));

-- instruments stay per-user (base schema "own instruments" policy unchanged):
-- members reconstruct any instrument they're missing from its deterministic id.

-- portfolio_members: readable by anyone who can access the portfolio. Members can
-- remove themselves (leave); the owner can remove anyone. No INSERT/UPDATE policy
-- — membership is granted only via redeem_invite().
drop policy if exists "read members"   on public.portfolio_members;
drop policy if exists "remove members" on public.portfolio_members;
create policy "read members" on public.portfolio_members
  for select using (can_access_portfolio(portfolio_id));
create policy "remove members" on public.portfolio_members
  for delete using (
    user_id = auth.uid()
    or exists (select 1 from public.portfolios p where p.id = portfolio_id and p.user_id = auth.uid())
  );

-- portfolio_invites: readable by people in the portfolio (owner sees outstanding /
-- used codes). Owner/member can delete (revoke) a code. Insert is RPC-only.
drop policy if exists "read invites"   on public.portfolio_invites;
drop policy if exists "delete invites" on public.portfolio_invites;
create policy "read invites" on public.portfolio_invites
  for select using (can_access_portfolio(portfolio_id));
create policy "delete invites" on public.portfolio_invites
  for delete using (can_access_portfolio(portfolio_id));

-- ---------------------------------------------------------------------------
-- RPCs (SECURITY DEFINER): a non-member can't even SELECT a portfolio under RLS,
-- so joining must go through a definer function that validates the code.
-- ---------------------------------------------------------------------------

-- Generate an 8-char single-use code for a portfolio you can access.
create or replace function public.create_invite(pid uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- no 0/O/1/I
  new_code text;
begin
  if not can_access_portfolio(pid) then
    raise exception 'not allowed to invite to this portfolio';
  end if;

  -- Once a portfolio is shared, give the owner an explicit membership row so the
  -- member list shows everyone consistently.
  insert into public.portfolio_members (portfolio_id, user_id, role, email)
  select p.id, p.user_id, 'owner', (select u.email from auth.users u where u.id = p.user_id)
  from public.portfolios p where p.id = pid
  on conflict (portfolio_id, user_id) do nothing;

  loop
    new_code := (
      select string_agg(substr(alphabet, (floor(random() * length(alphabet))::int) + 1, 1), '')
      from generate_series(1, 8)
    );
    exit when not exists (select 1 from public.portfolio_invites where code = new_code);
  end loop;

  insert into public.portfolio_invites (code, portfolio_id, created_by)
  values (new_code, pid, auth.uid());
  return new_code;
end;
$$;
-- Lock to signed-in users (Postgres grants EXECUTE to PUBLIC by default).
revoke execute on function public.create_invite(uuid) from public, anon;
grant  execute on function public.create_invite(uuid) to authenticated;

-- Redeem a single-use code: validates, consumes it, and grants membership.
-- Tolerant of dashes/spaces/case in the entered code.
create or replace function public.redeem_invite(invite_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.portfolio_invites%rowtype;
  me  uuid := auth.uid();
  norm text := upper(regexp_replace(coalesce(invite_code, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  if me is null then
    raise exception 'must be signed in';
  end if;

  select * into inv from public.portfolio_invites where code = norm for update;
  if not found then
    raise exception 'invalid code';
  end if;
  if inv.redeemed_by is not null then
    raise exception 'this code has already been used';
  end if;

  update public.portfolio_invites
    set redeemed_by = me, redeemed_at = now()
    where code = inv.code;

  insert into public.portfolio_members (portfolio_id, user_id, role, email)
  values (inv.portfolio_id, me, 'editor', (select u.email from auth.users u where u.id = me))
  on conflict (portfolio_id, user_id) do nothing;

  -- ensure the owner is in the member list too
  insert into public.portfolio_members (portfolio_id, user_id, role, email)
  select p.id, p.user_id, 'owner', (select u.email from auth.users u where u.id = p.user_id)
  from public.portfolios p where p.id = inv.portfolio_id
  on conflict (portfolio_id, user_id) do nothing;

  return inv.portfolio_id;
end;
$$;
revoke execute on function public.redeem_invite(text) from public, anon;
grant  execute on function public.redeem_invite(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime — membership changes push to members; replica identity full lets RLS
-- evaluate access on the changed row.
-- ---------------------------------------------------------------------------
alter table public.portfolio_members replica identity full;
alter table public.positions         replica identity full;
alter table public.transactions      replica identity full;
alter table public.portfolios        replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'portfolio_members'
  ) then
    execute 'alter publication supabase_realtime add table public.portfolio_members';
  end if;
end $$;
