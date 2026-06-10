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
import { cloudOn, cloudSelectAll, cloudUpsert } from "./cloud";
import { backfillAlerts } from "./repo";
import { supabase } from "./supabase";
import type { Instrument, Portfolio, Position, Transaction } from "./types";

export interface PushResult {
  success: boolean;
  failed: string[];
}

// Push every local row up. Used once on first login to adopt existing local data.
// Order matters for cloud FKs: portfolios before positions before transactions.
export async function pushAllLocal(): Promise<PushResult> {
  if (!cloudOn()) return { success: true, failed: [] };
  const failed: string[] = [];

  const portfolios = await select<Portfolio>("SELECT * FROM portfolios");
  if (!(await cloudUpsert("portfolios", portfolios.map((p) => ({ ...p, is_archived: !!p.is_archived })))))
    failed.push("portfolios");

  const instruments = await select<Instrument>("SELECT * FROM instruments");
  if (!(await cloudUpsert("instruments", instruments as unknown as Record<string, unknown>[], "user_id,id")))
    failed.push("instruments");

  const positions = await select<Position>("SELECT * FROM positions");
  if (!(await cloudUpsert("positions", positions as unknown as Record<string, unknown>[])))
    failed.push("positions");

  const transactions = await select<Transaction>("SELECT * FROM transactions");
  if (!(await cloudUpsert("transactions", transactions as unknown as Record<string, unknown>[])))
    failed.push("transactions");

  return { success: failed.length === 0, failed };
}

async function removeStale(table: string, keepIds: string[]): Promise<void> {
  if (keepIds.length === 0) {
    await execute(`DELETE FROM ${table}`);
    return;
  }
  const ph = keepIds.map(() => "?").join(",");
  await execute(`DELETE FROM ${table} WHERE id NOT IN (${ph})`, keepIds);
}

// Make local match the cloud. Upsert first (non-destructive), THEN remove rows
// that no longer exist in the cloud — so a failure mid-upsert leaves local intact.
export async function pullAll(): Promise<void> {
  if (!cloudOn()) return;
  const [portfolios, instruments, positions, transactions] = await Promise.all([
    cloudSelectAll<any>("portfolios"),
    cloudSelectAll<any>("instruments"),
    cloudSelectAll<any>("positions"),
    cloudSelectAll<any>("transactions"),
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

  // All cloud rows are now in local; remove anything the cloud no longer has.
  await removeStale("transactions", transactions.map((t: any) => t.id));
  await removeStale("positions", positions.map((p: any) => p.id));
  await removeStale("portfolios", portfolios.map((p: any) => p.id));
  await removeStale("instruments", instruments.map((i: any) => i.id));
  await execute("DELETE FROM alerts WHERE position_id NOT IN (SELECT id FROM positions)");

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
  await execute("DELETE FROM transactions");
  await execute("DELETE FROM alerts");
  await execute("DELETE FROM positions");
  await execute("DELETE FROM portfolios");
  await execute("DELETE FROM instruments");
}

// ---- realtime ----
let channel: RealtimeChannel | null = null;

export function subscribeRealtime(onRemoteChange: () => void): void {
  if (!supabase || !cloudOn()) return;
  unsubscribeRealtime();
  const ch = supabase.channel("portfolio-sync");
  for (const table of ["portfolios", "instruments", "positions", "transactions"]) {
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
