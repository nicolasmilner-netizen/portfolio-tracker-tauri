// Sync engine. Strategy (v1, single user across their own devices):
//  - on login: adopt local data into the cloud ONLY if the cloud is empty
//    (first-ever login). The destructive pull is gated on adoption succeeding
//    for EVERY table, so a partial cloud failure can never wipe local data.
//  - pull is upsert-first-then-remove-stale, so a mid-pull failure leaves local
//    intact (old rows preserved) rather than half-deleted.
//  - local mutations write-through to the cloud (see repo.ts).
//  - realtime: remote changes trigger a debounced re-pull.

import type { RealtimeChannel } from "@supabase/supabase-js";
import { execute, select } from "./db";
import { cloudOn, cloudSelectAll, cloudUpsert, cloudUserId } from "./cloud";
import { backfillAlerts, ensureInstrumentLocal, flushPendingPushes, repairCryptoYahooSymbols } from "./repo";
import { supabase } from "./supabase";
import type { Instrument, Portfolio, Position, Transaction } from "./types";

export interface PushResult {
  success: boolean;
  failed: string[];
}

// Push every local row up. Used once on first login to adopt existing local data.
// Order matters for cloud FKs: portfolios before positions before transactions.
// SHARED-SAFE: only adopt portfolios this user OWNS (user_id null = local-only, or
// equal to me). A shared book joined on another device — which can land in local
// before adoption ever runs — must never be re-stamped as mine.
export async function pushAllLocal(): Promise<PushResult> {
  if (!cloudOn()) return { success: true, failed: [] };
  const failed: string[] = [];
  const me = cloudUserId();

  const allPortfolios = await select<Portfolio>("SELECT * FROM portfolios");
  const portfolios = allPortfolios.filter((p) => p.user_id == null || p.user_id === me);
  const ownedIds = new Set(portfolios.map((p) => p.id));
  if (!(await cloudUpsert("portfolios", portfolios.map((p) => ({ ...p, is_archived: !!p.is_archived })))))
    failed.push("portfolios");

  const instruments = await select<Instrument>("SELECT * FROM instruments");
  if (!(await cloudUpsert("instruments", instruments as unknown as Record<string, unknown>[], "user_id,id")))
    failed.push("instruments");

  const positions = (await select<Position>("SELECT * FROM positions")).filter((p) =>
    ownedIds.has(p.portfolio_id),
  );
  if (!(await cloudUpsert("positions", positions as unknown as Record<string, unknown>[])))
    failed.push("positions");

  const transactions = (await select<Transaction>("SELECT * FROM transactions")).filter((t) =>
    ownedIds.has(t.portfolio_id),
  );
  if (!(await cloudUpsert("transactions", transactions as unknown as Record<string, unknown>[])))
    failed.push("transactions");

  return { success: failed.length === 0, failed };
}

async function removeStale(table: string, keepIds: string[]): Promise<void> {
  // Never delete a locally-created row whose cloud push hasn't been confirmed —
  // otherwise a transient write-through failure becomes permanent data loss when a
  // pull (which only sees cloud rows) deletes it. (`table` is an internal literal.)
  const guard = `AND id NOT IN (SELECT row_id FROM sync_pending WHERE table_name = '${table}')`;
  if (keepIds.length === 0) {
    await execute(`DELETE FROM ${table} WHERE 1=1 ${guard}`);
    return;
  }
  const ph = keepIds.map(() => "?").join(",");
  await execute(`DELETE FROM ${table} WHERE id NOT IN (${ph}) ${guard}`, keepIds);
}

// Instruments are per-user in the cloud, but shared positions reference
// instruments rebuilt locally (ensureInstrumentLocal). So keep any instrument
// that's either in the cloud set OR still referenced by a local position.
async function removeStaleInstruments(cloudIds: string[]): Promise<void> {
  if (cloudIds.length === 0) {
    await execute("DELETE FROM instruments WHERE id NOT IN (SELECT DISTINCT instrument_id FROM positions)");
    return;
  }
  const ph = cloudIds.map(() => "?").join(",");
  await execute(
    `DELETE FROM instruments WHERE id NOT IN (${ph}) AND id NOT IN (SELECT DISTINCT instrument_id FROM positions)`,
    cloudIds,
  );
}

// Make local match the cloud. Upsert first (non-destructive), THEN remove rows
// that no longer exist in the cloud — so a failure mid-upsert leaves local intact.
export async function pullAll(): Promise<void> {
  if (!cloudOn()) return;
  // Retry any never-synced local rows first, so they're in the cloud set below and
  // survive stale-deletion.
  await flushPendingPushes();
  const [portfolios, instruments, positions, transactions, members] = await Promise.all([
    cloudSelectAll<any>("portfolios"),
    cloudSelectAll<any>("instruments"),
    cloudSelectAll<any>("positions"),
    cloudSelectAll<any>("transactions"),
    cloudSelectAll<any>("portfolio_members"),
  ]);

  for (const i of instruments) {
    await execute(
      `INSERT OR REPLACE INTO instruments (id, symbol, name, asset_class, exchange_mic, native_currency_code, yahoo_symbol, coingecko_id, lot_size, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [i.id, i.symbol, i.name ?? null, i.asset_class, i.exchange_mic ?? null, i.native_currency_code, i.yahoo_symbol ?? null, i.coingecko_id ?? null, i.lot_size ?? null, i.created_at ?? new Date().toISOString()],
    );
  }
  for (const p of portfolios) {
    await execute(
      `INSERT OR REPLACE INTO portfolios (id, user_id, name, reporting_currency_code, is_archived, sort_order, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [p.id, p.user_id ?? null, p.name, p.reporting_currency_code ?? "AUD", p.is_archived ? 1 : 0, p.sort_order ?? 0, p.created_at, p.updated_at],
    );
  }
  for (const p of positions) {
    await execute(
      `INSERT OR REPLACE INTO positions (id, portfolio_id, instrument_id, direction, status, cost_method, stop_price, tp1_price, tp1_qty_pct, tp2_price, tp2_qty_pct, opened_at, closed_at, note, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [p.id, p.portfolio_id, p.instrument_id, p.direction, p.status, p.cost_method ?? "average", p.stop_price ?? null, p.tp1_price ?? null, p.tp1_qty_pct ?? null, p.tp2_price ?? null, p.tp2_qty_pct ?? null, p.opened_at ?? null, p.closed_at ?? null, p.note ?? null, p.created_at, p.updated_at],
    );
  }
  for (const t of transactions) {
    await execute(
      `INSERT OR REPLACE INTO transactions (id, position_id, portfolio_id, side, quantity, price, fee, fee_currency_code, trade_currency_code, executed_at, fx_rate_to_aud, external_ref, content_hash, note, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [t.id, t.position_id, t.portfolio_id, t.side, t.quantity, t.price, t.fee ?? 0, t.fee_currency_code ?? null, t.trade_currency_code, t.executed_at, t.fx_rate_to_aud ?? null, t.external_ref ?? null, t.content_hash ?? null, t.note ?? null, t.created_at],
    );
  }

  // Shared positions can reference instruments this device never traded — rebuild
  // them locally from their ids so the read model can join instrument data.
  const haveInstr = new Set(
    (await select<{ id: string }>("SELECT id FROM instruments")).map((r) => r.id),
  );
  for (const p of positions) {
    if (!haveInstr.has(p.instrument_id)) await ensureInstrumentLocal(p.instrument_id);
  }

  // Mirror membership (fully derived from the cloud — wipe + refill).
  await execute("DELETE FROM portfolio_members");
  for (const m of members) {
    await execute(
      "INSERT OR REPLACE INTO portfolio_members (portfolio_id, user_id, role, email, joined_at) VALUES (?,?,?,?,?)",
      [m.portfolio_id, m.user_id, m.role ?? "editor", m.email ?? null, m.joined_at ?? null],
    );
  }

  // All cloud rows are now in local; remove anything the cloud no longer has.
  await removeStale("transactions", transactions.map((t: any) => t.id));
  await removeStale("positions", positions.map((p: any) => p.id));
  await removeStale("portfolios", portfolios.map((p: any) => p.id));
  await removeStaleInstruments(instruments.map((i: any) => i.id));
  await execute("DELETE FROM alerts WHERE position_id NOT IN (SELECT id FROM positions)");

  // Cloud may hold crypto instruments with broken Yahoo symbols (pair tickers);
  // re-derive + push so pricing/charts resolve and the fix sticks across devices.
  await repairCryptoYahooSymbols();
  await backfillAlerts();
}

export async function syncOnLogin(): Promise<void> {
  if (!cloudOn()) return;
  const existing = await cloudSelectAll<any>("portfolios");
  if (existing.length === 0) {
    // First-ever login: adopt existing local data into the (empty) cloud.
    const adopt = await pushAllLocal();
    // SAFETY: never run the destructive pull if any table failed to land in the
    // cloud — that would destroy local-only data. Keep local; retry next time.
    if (!adopt.success) {
      console.error(`sync: cloud adoption incomplete (${adopt.failed.join(", ")}); keeping local data, skipping pull`);
      return;
    }
  }
  await pullAll();
}

export async function clearLocalUserData(): Promise<void> {
  await execute("DELETE FROM sync_pending");
  await execute("DELETE FROM transactions");
  await execute("DELETE FROM alerts");
  await execute("DELETE FROM positions");
  await execute("DELETE FROM portfolio_members");
  await execute("DELETE FROM portfolios");
  await execute("DELETE FROM instruments");
}

// ---- realtime ----
let channel: RealtimeChannel | null = null;

export function subscribeRealtime(onRemoteChange: () => void): void {
  if (!supabase || !cloudOn()) return;
  unsubscribeRealtime();
  const ch = supabase.channel("portfolio-sync");
  for (const table of ["portfolios", "instruments", "positions", "transactions", "portfolio_members"]) {
    ch.on("postgres_changes", { event: "*", schema: "public", table }, onRemoteChange);
  }
  ch.subscribe();
  channel = ch;
}

export function unsubscribeRealtime(): void {
  if (channel && supabase) {
    supabase.removeChannel(channel);
    channel = null;
  }
}
