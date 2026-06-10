// Data access + derived-state assembly. SQLite via tauri-plugin-sql (positional
// `?` placeholders). Transactions are the source of truth; position state is
// derived through src/lib/portfolio/compute.

import { execute, select } from "./db";
import type {
  Alert,
  AlertTrigger,
  AlertType,
  AssetClass,
  Direction,
  Instrument,
  Portfolio,
  PortfolioMember,
  Position,
  Transaction,
  TxSide,
} from "./types";
import {
  computePositionState,
  exitPlan,
  railGeometry,
  riskPerUnit,
  riskReward,
  unrealizedPnl,
  type ExitPlan,
  type PositionState,
  type RailGeometry,
} from "./portfolio/compute";
import { toAud, type FxMap } from "./fx";
import { cloudDelete, cloudOn, cloudUpsert } from "./cloud";
import type { ParsedTrade } from "./csv";
import type { PerfTx } from "./portfolio/performance";
import { normalizeCryptoSymbol } from "./symbols";

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// ---- durable "needs cloud push" set (see migration 0004) ----
async function markPending(table: string, id: string): Promise<void> {
  await execute("INSERT OR IGNORE INTO sync_pending (table_name, row_id) VALUES (?, ?)", [table, id]);
}
async function clearPending(table: string, id: string): Promise<void> {
  await execute("DELETE FROM sync_pending WHERE table_name = ? AND row_id = ?", [table, id]);
}

/**
 * Retry any local rows whose cloud push previously failed (best-effort write-through
 * can leave a row local-only on a network blip / RLS rejection). Called at the start
 * of every pull so transient failures self-heal before stale-deletion runs.
 */
export async function flushPendingPushes(): Promise<void> {
  if (!cloudOn()) return;
  const pend = await select<{ table_name: string; row_id: string }>(
    "SELECT table_name, row_id FROM sync_pending",
  );
  if (!pend.length) return;
  const positionIds = new Set<string>();
  for (const p of pend) {
    if (p.table_name === "positions") {
      positionIds.add(p.row_id);
    } else {
      const tx = (await select<{ position_id: string }>(
        "SELECT position_id FROM transactions WHERE id = ?",
        [p.row_id],
      ))[0];
      if (tx) positionIds.add(tx.position_id);
      else await clearPending("transactions", p.row_id); // row gone locally — drop the stale marker
    }
  }
  for (const id of positionIds) {
    await pushPositionRow(id);
    await pushTransactionsForPosition(id);
  }
}

// ---- cloud write-through helpers (no-op unless logged in) ----
async function pushPortfolioRow(id: string): Promise<void> {
  if (!cloudOn()) return;
  const r = (await select<Portfolio>("SELECT * FROM portfolios WHERE id = ?", [id]))[0];
  if (r) await cloudUpsert("portfolios", [{ ...r, is_archived: !!r.is_archived }]);
}
async function pushInstrumentRow(id: string): Promise<void> {
  if (!cloudOn()) return;
  const r = (await select<Instrument>("SELECT * FROM instruments WHERE id = ?", [id]))[0];
  if (r) await cloudUpsert("instruments", [{ ...r }], "user_id,id");
}
/** Returns true on success. On failure the row stays in sync_pending so the next
 *  pull retries it AND won't stale-delete it (preventing silent data loss). */
async function pushPositionRow(id: string): Promise<boolean> {
  if (!cloudOn()) return true;
  const r = (await select<Position>("SELECT * FROM positions WHERE id = ?", [id]))[0];
  if (!r) {
    await clearPending("positions", id);
    return true;
  }
  await markPending("positions", id);
  const ok = await cloudUpsert("positions", [{ ...r }]);
  if (ok) await clearPending("positions", id);
  return ok;
}
async function pushTransactionsForPosition(positionId: string): Promise<boolean> {
  if (!cloudOn()) return true;
  const rows = await select<Transaction>("SELECT * FROM transactions WHERE position_id = ?", [positionId]);
  if (!rows.length) return true;
  for (const t of rows) await markPending("transactions", t.id);
  const ok = await cloudUpsert("transactions", rows as unknown as Record<string, unknown>[]);
  if (ok) for (const t of rows) await clearPending("transactions", t.id);
  return ok;
}

// ---------------------------------------------------------------------------
// Markets
// ---------------------------------------------------------------------------
export type Market = "US" | "ASX" | "HK" | "CRYPTO";
export const MARKET_LIST: Market[] = ["US", "ASX", "HK", "CRYPTO"];

interface MarketSpec {
  mic: string;
  currency: string;
  asset: AssetClass;
  yahoo: (symbol: string) => string;
  label: string;
}
const MARKETS: Record<Market, MarketSpec> = {
  US: { mic: "US", currency: "USD", asset: "equity", yahoo: (s) => s, label: "US" },
  ASX: { mic: "XASX", currency: "AUD", asset: "equity", yahoo: (s) => `${s}.AX`, label: "ASX" },
  HK: { mic: "XHKG", currency: "HKD", asset: "equity", yahoo: (s) => `${s}.HK`, label: "HK" },
  CRYPTO: { mic: "CRYPTO", currency: "USD", asset: "crypto", yahoo: (s) => `${s}-USD`, label: "CRYPTO" },
};
export function marketLabel(m: Market): string {
  return MARKETS[m].label;
}

// ---------------------------------------------------------------------------
// Portfolios
// ---------------------------------------------------------------------------
export async function listPortfolios(): Promise<Portfolio[]> {
  return select<Portfolio>(
    "SELECT * FROM portfolios WHERE is_archived = 0 ORDER BY sort_order, created_at",
  );
}

export async function createPortfolio(name: string): Promise<Portfolio> {
  const id = uid();
  const ts = nowIso();
  const order =
    (await select<{ n: number }>("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM portfolios"))[0]
      ?.n ?? 0;
  await execute(
    "INSERT INTO portfolios (id, name, reporting_currency_code, sort_order, created_at, updated_at) VALUES (?, ?, 'AUD', ?, ?, ?)",
    [id, name.trim(), order, ts, ts],
  );
  await pushPortfolioRow(id);
  return {
    id,
    user_id: null,
    name: name.trim(),
    reporting_currency_code: "AUD",
    is_archived: 0,
    sort_order: order,
    created_at: ts,
    updated_at: ts,
  };
}

export async function renamePortfolio(id: string, name: string): Promise<void> {
  await execute("UPDATE portfolios SET name = ?, updated_at = ? WHERE id = ?", [
    name.trim(),
    nowIso(),
    id,
  ]);
  await pushPortfolioRow(id);
}

/** Delete a portfolio and everything under it. */
export async function deletePortfolio(id: string): Promise<void> {
  await execute(
    "DELETE FROM sync_pending WHERE table_name = 'transactions' AND row_id IN (SELECT id FROM transactions WHERE portfolio_id = ?)",
    [id],
  );
  await execute(
    "DELETE FROM sync_pending WHERE table_name = 'positions' AND row_id IN (SELECT id FROM positions WHERE portfolio_id = ?)",
    [id],
  );
  await execute(
    "DELETE FROM alerts WHERE position_id IN (SELECT id FROM positions WHERE portfolio_id = ?)",
    [id],
  );
  await execute("DELETE FROM transactions WHERE portfolio_id = ?", [id]);
  await execute("DELETE FROM positions WHERE portfolio_id = ?", [id]);
  await execute("DELETE FROM portfolios WHERE id = ?", [id]);
  await cloudDelete("portfolios", "id", [id]); // cascades positions + transactions in cloud
}

// ---------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------
export async function findOrCreateInstrument(input: {
  symbol: string;
  market: Market;
  name?: string | null;
}): Promise<Instrument> {
  let symbol = input.symbol.trim().toUpperCase();
  if (input.market === "CRYPTO") symbol = normalizeCryptoSymbol(symbol);
  const spec = MARKETS[input.market];
  const id = `${input.market.toLowerCase()}:${symbol}`;
  const existing = await select<Instrument>("SELECT * FROM instruments WHERE id = ?", [id]);
  if (existing[0]) return existing[0];

  const created_at = nowIso();
  await execute(
    `INSERT INTO instruments (id, symbol, name, asset_class, exchange_mic, native_currency_code, yahoo_symbol, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, symbol, input.name ?? symbol, spec.asset, spec.mic, spec.currency, spec.yahoo(symbol), created_at],
  );
  await pushInstrumentRow(id);
  return {
    id,
    symbol,
    name: input.name ?? symbol,
    asset_class: spec.asset,
    exchange_mic: spec.mic,
    native_currency_code: spec.currency,
    yahoo_symbol: spec.yahoo(symbol),
    coingecko_id: null,
    lot_size: null,
    created_at,
  };
}

/**
 * Repair crypto instruments imported with pair-style tickers (BTCUSD /
 * COINBASE:BTCUSD) whose generated Yahoo symbol was wrong, so quotes + charts
 * resolve. Re-derives yahoo_symbol from the base coin; idempotent; pushes fixes
 * to the cloud so they stick. Returns how many rows were corrected. Leaves the
 * instrument id/symbol untouched (positions stay linked).
 */
export async function repairCryptoYahooSymbols(): Promise<number> {
  const rows = await select<{ id: string; symbol: string; yahoo_symbol: string | null }>(
    "SELECT id, symbol, yahoo_symbol FROM instruments WHERE asset_class = 'crypto'",
  );
  let fixed = 0;
  for (const r of rows) {
    const correct = `${normalizeCryptoSymbol(r.symbol)}-USD`;
    if (r.yahoo_symbol !== correct) {
      await execute("UPDATE instruments SET yahoo_symbol = ? WHERE id = ?", [correct, r.id]);
      await pushInstrumentRow(r.id);
      fixed++;
    }
  }
  return fixed;
}

/**
 * Recreate a local instrument row from its deterministic id (`market:symbol`),
 * used when pulling a shared position for a ticker this device has never traded.
 * Instruments stay per-user in the cloud, so we rebuild rather than sync them.
 * No cloud write-through.
 */
export async function ensureInstrumentLocal(id: string): Promise<void> {
  const existing = await select<{ id: string }>("SELECT id FROM instruments WHERE id = ?", [id]);
  if (existing[0]) return;
  const sep = id.indexOf(":");
  if (sep < 0) return;
  const market = id.slice(0, sep).toUpperCase() as Market;
  const symbol = id.slice(sep + 1);
  const spec = MARKETS[market];
  if (!spec) return;
  await execute(
    `INSERT OR IGNORE INTO instruments (id, symbol, name, asset_class, exchange_mic, native_currency_code, yahoo_symbol, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, symbol, symbol, spec.asset, spec.mic, spec.currency, spec.yahoo(symbol), nowIso()],
  );
}

// ---------------------------------------------------------------------------
// Shared-portfolio membership (local mirror of the cloud; see src/lib/sharing.ts)
// ---------------------------------------------------------------------------
export async function listMembers(portfolioId: string): Promise<PortfolioMember[]> {
  return select<PortfolioMember>(
    "SELECT * FROM portfolio_members WHERE portfolio_id = ? ORDER BY joined_at",
    [portfolioId],
  );
}

/** Member count per portfolio, for the sidebar "shared · N" chip. */
export async function memberCounts(): Promise<Record<string, number>> {
  const rows = await select<{ portfolio_id: string; n: number }>(
    "SELECT portfolio_id, COUNT(*) AS n FROM portfolio_members GROUP BY portfolio_id",
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.portfolio_id] = r.n;
  return out;
}

/** Manual price (M2). M3 replaces this with live quotes. */
export async function setManualQuote(instrumentId: string, price: number): Promise<void> {
  await execute(
    `INSERT INTO quotes (instrument_id, price, change_pct, as_of, source)
     VALUES (?, ?, 0, ?, 'manual')
     ON CONFLICT(instrument_id) DO UPDATE SET price = excluded.price, as_of = excluded.as_of, source = 'manual'`,
    [instrumentId, price, nowIso()],
  );
}

// ---------------------------------------------------------------------------
// Positions + transactions
// ---------------------------------------------------------------------------
export interface TradeEntryInput {
  portfolioId: string;
  symbol: string;
  market: Market;
  name?: string | null;
  direction?: Direction;
  side?: TxSide;
  quantity: number;
  price: number;
  fee?: number;
  executedAt?: string;
  stop?: number | null;
  tp1?: number | null;
  tp1Pct?: number | null;
  tp2?: number | null;
  tp2Pct?: number | null;
  note?: string | null;
}

/**
 * Record a manual trade: resolve/create the instrument, reuse the open position
 * for (portfolio, instrument, direction) or open a new one, insert the fill, and
 * refresh derived status.
 */
export async function createTradeEntry(input: TradeEntryInput): Promise<string> {
  const direction: Direction = input.direction ?? "long";
  const side: TxSide = input.side ?? (direction === "long" ? "buy" : "sell");
  const instrument = await findOrCreateInstrument({
    symbol: input.symbol,
    market: input.market,
    name: input.name,
  });
  const executedAt = input.executedAt ?? nowIso();

  const open = await select<Position>(
    "SELECT * FROM positions WHERE portfolio_id = ? AND instrument_id = ? AND direction = ? AND status = 'open' LIMIT 1",
    [input.portfolioId, instrument.id, direction],
  );

  let positionId: string;
  if (open[0]) {
    positionId = open[0].id;
    if (hasPlan(input)) await updatePositionPlan(positionId, input);
  } else {
    positionId = uid();
    const ts = nowIso();
    await execute(
      `INSERT INTO positions
        (id, portfolio_id, instrument_id, direction, status, cost_method,
         stop_price, tp1_price, tp1_qty_pct, tp2_price, tp2_qty_pct, opened_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'open', 'average', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        positionId, input.portfolioId, instrument.id, direction,
        input.stop ?? null, input.tp1 ?? null, input.tp1Pct ?? null,
        input.tp2 ?? null, input.tp2Pct ?? null, executedAt, ts, ts,
      ],
    );
  }

  await execute(
    `INSERT INTO transactions
      (id, position_id, portfolio_id, side, quantity, price, fee, trade_currency_code, executed_at, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid(), positionId, input.portfolioId, side, input.quantity, input.price,
      input.fee ?? 0, instrument.native_currency_code, executedAt, input.note ?? null, nowIso(),
    ],
  );

  await refreshPositionStatus(positionId, direction);
  await syncAlertsForPosition(positionId);
  await pushInstrumentRow(instrument.id);
  await pushPositionRow(positionId);
  await pushTransactionsForPosition(positionId);
  return positionId;
}

export interface ImportResult {
  imported: number;
  skipped: number; // duplicates (content_hash already present)
  errors: { hash: string; message: string }[];
  cloudFailed: number; // positions saved locally but whose cloud push failed (will retry on next sync)
}

/**
 * Bulk-import mapped CSV trades (M7). Trades are replayed in chronological order
 * so open/close state stays correct (a buy→sell-all→buy reopens a new position).
 * Every fill carries a content_hash; a row whose hash already exists is skipped,
 * so re-importing the same file is a no-op. Long-only in v1 (CSV exports don't
 * carry direction). Cloud write-through happens once per touched position.
 */
export async function importParsedTrades(
  portfolioId: string,
  trades: ParsedTrade[],
): Promise<ImportResult> {
  const direction: Direction = "long";
  // Deterministic replay order: by time, then buys before sells on a tie so a
  // same-instant round trip can't sell before it buys (date-only / newest-first
  // exports otherwise leave ordering to file order).
  const ordered = [...trades].sort(
    (a, b) =>
      a.executedAt.localeCompare(b.executedAt) ||
      (a.side === b.side ? 0 : a.side === "buy" ? -1 : 1),
  );
  const result: ImportResult = { imported: 0, skipped: 0, errors: [], cloudFailed: 0 };
  const touched = new Set<string>(); // positionIds
  const instruments = new Set<string>(); // instrumentIds
  // Strictly-increasing created_at across the batch so same-timestamp fills keep a
  // stable, correct fold order in the derived avg-cost/P&L (compute tiebreaks on it).
  const baseMs = Date.now();

  for (let i = 0; i < ordered.length; i++) {
    const t = ordered[i];
    const createdAt = new Date(baseMs + i).toISOString();
    try {
      const dup = await select<{ one: number }>(
        "SELECT 1 AS one FROM transactions WHERE content_hash = ? LIMIT 1",
        [t.contentHash],
      );
      if (dup[0]) {
        result.skipped++;
        continue;
      }

      const instrument = await findOrCreateInstrument({ symbol: t.symbol, market: t.market });
      instruments.add(instrument.id);

      const open = await select<Position>(
        "SELECT id FROM positions WHERE portfolio_id = ? AND instrument_id = ? AND direction = ? AND status = 'open' LIMIT 1",
        [portfolioId, instrument.id, direction],
      );
      let positionId: string;
      if (open[0]) {
        positionId = open[0].id;
      } else {
        positionId = uid();
        const ts = nowIso();
        await execute(
          `INSERT INTO positions (id, portfolio_id, instrument_id, direction, status, cost_method, opened_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'open', 'average', ?, ?, ?)`,
          [positionId, portfolioId, instrument.id, direction, t.executedAt, ts, ts],
        );
      }

      await execute(
        `INSERT INTO transactions
          (id, position_id, portfolio_id, side, quantity, price, fee, trade_currency_code, executed_at, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uid(), positionId, portfolioId, t.side, t.quantity, t.price, t.fee, instrument.native_currency_code, t.executedAt, t.contentHash, createdAt],
      );

      await refreshPositionStatus(positionId, direction);
      touched.add(positionId);
      result.imported++;
    } catch (e) {
      const msg = String(e);
      // The ux_tx_hash unique index is a backstop for the explicit dedup check above.
      if (/unique|constraint/i.test(msg)) result.skipped++;
      else result.errors.push({ hash: t.contentHash, message: msg });
    }
  }

  for (const id of instruments) await pushInstrumentRow(id);
  for (const id of touched) {
    await syncAlertsForPosition(id);
    const okPos = await pushPositionRow(id);
    const okTx = await pushTransactionsForPosition(id);
    if (cloudOn() && (!okPos || !okTx)) result.cloudFailed++;
  }
  return result;
}

function hasPlan(i: Partial<TradeEntryInput>): boolean {
  return (
    i.stop != null || i.tp1 != null || i.tp1Pct != null || i.tp2 != null || i.tp2Pct != null
  );
}

export async function updatePositionPlan(
  positionId: string,
  plan: { stop?: number | null; tp1?: number | null; tp1Pct?: number | null; tp2?: number | null; tp2Pct?: number | null },
): Promise<void> {
  await execute(
    `UPDATE positions SET stop_price = ?, tp1_price = ?, tp1_qty_pct = ?, tp2_price = ?, tp2_qty_pct = ?, updated_at = ? WHERE id = ?`,
    [plan.stop ?? null, plan.tp1 ?? null, plan.tp1Pct ?? null, plan.tp2 ?? null, plan.tp2Pct ?? null, nowIso(), positionId],
  );
  await syncAlertsForPosition(positionId);
  await pushPositionRow(positionId);
}

export async function addTransaction(input: {
  positionId: string;
  portfolioId: string;
  direction: Direction;
  side: TxSide;
  quantity: number;
  price: number;
  fee?: number;
  tradeCurrency: string;
  executedAt?: string;
  note?: string | null;
  externalRef?: string | null;
}): Promise<void> {
  await execute(
    `INSERT INTO transactions
      (id, position_id, portfolio_id, side, quantity, price, fee, trade_currency_code, executed_at, external_ref, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uid(), input.positionId, input.portfolioId, input.side, input.quantity, input.price,
      input.fee ?? 0, input.tradeCurrency, input.executedAt ?? nowIso(), input.externalRef ?? null, input.note ?? null, nowIso(),
    ],
  );
  await refreshPositionStatus(input.positionId, input.direction);
  await syncAlertsForPosition(input.positionId);
  await pushPositionRow(input.positionId);
  await pushTransactionsForPosition(input.positionId);
}

/**
 * Log the actual fill that confirms a hit alert (TP1 / TP2 / stop). The closing
 * side is derived from direction; the fill is tagged with the level so the UI can
 * mark that target "sold" and stop prompting. The app never does this on its own —
 * it's the user confirming a real fill.
 */
export async function logExit(input: {
  positionId: string;
  portfolioId: string;
  direction: Direction;
  tradeCurrency: string;
  level: "tp1" | "tp2" | "stop";
  quantity: number;
  price: number;
  fee?: number;
  executedAt?: string;
}): Promise<void> {
  await addTransaction({
    positionId: input.positionId,
    portfolioId: input.portfolioId,
    direction: input.direction,
    side: input.direction === "long" ? "sell" : "buy",
    quantity: input.quantity,
    price: input.price,
    fee: input.fee ?? 0,
    tradeCurrency: input.tradeCurrency,
    executedAt: input.executedAt,
    externalRef: input.level,
    note: `${input.level.toUpperCase()} exit`,
  });
}

export async function deletePosition(id: string): Promise<void> {
  await execute(
    "DELETE FROM sync_pending WHERE table_name = 'transactions' AND row_id IN (SELECT id FROM transactions WHERE position_id = ?)",
    [id],
  );
  await execute("DELETE FROM sync_pending WHERE table_name = 'positions' AND row_id = ?", [id]);
  await execute("DELETE FROM alerts WHERE position_id = ?", [id]);
  await execute("DELETE FROM transactions WHERE position_id = ?", [id]);
  await execute("DELETE FROM positions WHERE id = ?", [id]);
  await cloudDelete("positions", "id", [id]); // cascades transactions in cloud
}

/** Correct a fill's trade date and re-derive the position (ordering / open-close). */
export async function updateTransactionDate(
  id: string,
  positionId: string,
  direction: Direction,
  executedAt: string,
): Promise<void> {
  await execute("UPDATE transactions SET executed_at = ? WHERE id = ?", [executedAt, id]);
  await refreshPositionStatus(positionId, direction);
  await syncAlertsForPosition(positionId);
  await pushPositionRow(positionId);
  await pushTransactionsForPosition(positionId);
}

export async function deleteTransaction(id: string, positionId: string, direction: Direction): Promise<void> {
  await execute("DELETE FROM transactions WHERE id = ?", [id]);
  await clearPending("transactions", id);
  await refreshPositionStatus(positionId, direction);
  await syncAlertsForPosition(positionId);
  await cloudDelete("transactions", "id", [id]);
  await pushPositionRow(positionId);
}

/** Recompute and persist a position's open/closed status from its ledger. */
async function refreshPositionStatus(positionId: string, direction: Direction): Promise<void> {
  const txs = await select<Transaction>(
    "SELECT * FROM transactions WHERE position_id = ? ORDER BY executed_at, created_at, id",
    [positionId],
  );
  const state = computePositionState(txs, direction);
  const openedAt = txs.length ? txs[0].executed_at : null;
  await execute(
    "UPDATE positions SET status = ?, closed_at = ?, opened_at = COALESCE(opened_at, ?), updated_at = ? WHERE id = ?",
    [state.status, state.closedAt, openedAt, nowIso(), positionId],
  );
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------
/** Rebuild a position's armed alerts from its current stop/TP plan (open only). */
export async function syncAlertsForPosition(positionId: string): Promise<void> {
  const pos = (await select<Position>("SELECT * FROM positions WHERE id = ?", [positionId]))[0];
  if (!pos) return;
  if (pos.status !== "open") {
    await execute("DELETE FROM alerts WHERE position_id = ?", [positionId]);
    return;
  }

  const long = pos.direction === "long";
  const levels: { type: AlertType; price: number | null; trig: AlertTrigger }[] = [
    { type: "stop", price: pos.stop_price, trig: long ? "crosses_below" : "crosses_above" },
    { type: "tp1", price: pos.tp1_price, trig: long ? "crosses_above" : "crosses_below" },
    { type: "tp2", price: pos.tp2_price, trig: long ? "crosses_above" : "crosses_below" },
  ];
  const present = levels.filter((l) => l.price != null);

  for (const l of present) {
    // Preserve a triggered alert when its price level is UNCHANGED — so logging a
    // fill (or any other edit) doesn't re-arm an already-hit TP and re-fire its
    // toast. Only a genuinely changed threshold re-arms.
    await execute(
      `INSERT INTO alerts (id, position_id, alert_type, threshold_price, direction_trigger, status, armed_at)
       VALUES (?, ?, ?, ?, ?, 'armed', ?)
       ON CONFLICT(position_id, alert_type) DO UPDATE SET
         direction_trigger = excluded.direction_trigger,
         status          = CASE WHEN alerts.threshold_price = excluded.threshold_price THEN alerts.status          ELSE 'armed' END,
         armed_at        = CASE WHEN alerts.threshold_price = excluded.threshold_price THEN alerts.armed_at        ELSE excluded.armed_at END,
         triggered_at    = CASE WHEN alerts.threshold_price = excluded.threshold_price THEN alerts.triggered_at    ELSE NULL END,
         triggered_price = CASE WHEN alerts.threshold_price = excluded.threshold_price THEN alerts.triggered_price ELSE NULL END,
         notified_at     = CASE WHEN alerts.threshold_price = excluded.threshold_price THEN alerts.notified_at     ELSE NULL END,
         threshold_price = excluded.threshold_price`,
      [uid(), positionId, l.type, l.price, l.trig, nowIso()],
    );
  }

  // Drop alerts for levels that are no longer set.
  const keep = present.map((l) => l.type);
  if (keep.length) {
    const ph = keep.map(() => "?").join(",");
    await execute(`DELETE FROM alerts WHERE position_id = ? AND alert_type NOT IN (${ph})`, [
      positionId,
      ...keep,
    ]);
  } else {
    await execute("DELETE FROM alerts WHERE position_id = ?", [positionId]);
  }
}

export interface TriggeredAlert {
  alertId: string;
  positionId: string;
  symbol: string;
  alertType: AlertType;
  threshold: number;
  price: number;
}

/** Check armed alerts against the latest quotes; mark crossings triggered. */
export async function evaluateAlerts(): Promise<TriggeredAlert[]> {
  const rows = await select<{
    id: string;
    position_id: string;
    alert_type: AlertType;
    threshold_price: number;
    direction_trigger: AlertTrigger;
    symbol: string;
    last_price: number | null;
  }>(
    `SELECT a.id, a.position_id, a.alert_type, a.threshold_price, a.direction_trigger,
            i.symbol, q.price AS last_price
     FROM alerts a
     JOIN positions p ON p.id = a.position_id
     JOIN instruments i ON i.id = p.instrument_id
     LEFT JOIN quotes q ON q.instrument_id = p.instrument_id
     WHERE a.status = 'armed' AND p.status = 'open'`,
  );

  const triggered: TriggeredAlert[] = [];
  const at = nowIso();
  for (const r of rows) {
    if (r.last_price == null) continue;
    const hit =
      r.direction_trigger === "crosses_above"
        ? r.last_price >= r.threshold_price
        : r.last_price <= r.threshold_price;
    if (!hit) continue;
    await execute(
      "UPDATE alerts SET status = 'triggered', triggered_at = ?, triggered_price = ?, notified_at = ? WHERE id = ?",
      [at, r.last_price, at, r.id],
    );
    triggered.push({
      alertId: r.id,
      positionId: r.position_id,
      symbol: r.symbol,
      alertType: r.alert_type,
      threshold: r.threshold_price,
      price: r.last_price,
    });
  }
  return triggered;
}

/** Create armed alerts for any open position with stop/TP levels but no alerts. */
export async function backfillAlerts(): Promise<void> {
  const positions = await select<Position>(
    `SELECT p.* FROM positions p
     WHERE p.status = 'open'
       AND (p.stop_price IS NOT NULL OR p.tp1_price IS NOT NULL OR p.tp2_price IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.position_id = p.id)`,
  );
  for (const p of positions) await syncAlertsForPosition(p.id);
}

// ---------------------------------------------------------------------------
// Enriched read model
// ---------------------------------------------------------------------------
export interface EnrichedPosition {
  position: Position;
  instrument: Instrument;
  transactions: Transaction[];
  state: PositionState;
  lastPrice: number | null;
  lastPriceSource: "quote" | "last-fill" | null;
  valueNative: number | null;
  valueAud: number | null;
  unrealizedNative: number | null;
  unrealizedAud: number | null;
  realizedAud: number | null;
  dayChangePct: number | null;
  dayChangeNative: number | null;
  dayChangeAud: number | null;
  rail: RailGeometry;
  rr1: number | null;
  alerts: Alert[];
  plan: ExitPlan;
}

export async function listEnrichedPositions(
  portfolioId: string,
  fx: FxMap,
  opts: { includeClosed?: boolean } = {},
): Promise<EnrichedPosition[]> {
  const statusClause = opts.includeClosed ? "" : "AND p.status = 'open'";
  const positions = await select<Position>(
    `SELECT p.* FROM positions p WHERE p.portfolio_id = ? ${statusClause} ORDER BY p.created_at`,
    [portfolioId],
  );
  if (positions.length === 0) return [];

  const instruments = await select<Instrument>("SELECT * FROM instruments");
  const byInstrument = new Map(instruments.map((i) => [i.id, i]));
  const quotes = await select<{
    instrument_id: string;
    price: number;
    prev_close: number | null;
    change_pct: number;
  }>("SELECT instrument_id, price, prev_close, change_pct FROM quotes");
  const quoteMap = new Map(quotes.map((q) => [q.instrument_id, q]));
  const allTx = await select<Transaction>(
    "SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY executed_at",
    [portfolioId],
  );
  const txByPosition = new Map<string, Transaction[]>();
  for (const t of allTx) {
    const arr = txByPosition.get(t.position_id) ?? [];
    arr.push(t);
    txByPosition.set(t.position_id, arr);
  }

  const allAlerts = await select<Alert>(
    "SELECT a.* FROM alerts a JOIN positions p ON p.id = a.position_id WHERE p.portfolio_id = ?",
    [portfolioId],
  );
  const alertsByPosition = new Map<string, Alert[]>();
  for (const a of allAlerts) {
    const arr = alertsByPosition.get(a.position_id) ?? [];
    arr.push(a);
    alertsByPosition.set(a.position_id, arr);
  }

  return positions.map((position) => {
    const instrument = byInstrument.get(position.instrument_id)!;
    const transactions = txByPosition.get(position.id) ?? [];
    const state = computePositionState(transactions, position.direction);

    const quote = quoteMap.get(position.instrument_id) ?? null;
    let lastPrice: number | null = quote ? quote.price : null;
    let lastPriceSource: "quote" | "last-fill" | null = lastPrice != null ? "quote" : null;
    if (lastPrice == null && transactions.length) {
      lastPrice = transactions[transactions.length - 1].price;
      lastPriceSource = "last-fill";
    }

    const dirSign = position.direction === "long" ? 1 : -1;
    const prevClose = quote ? quote.prev_close : null;
    const dayChangeNative =
      lastPrice != null && prevClose != null
        ? state.currentQty * (lastPrice - prevClose) * dirSign
        : null;

    const unrealizedNative = unrealizedPnl(state, lastPrice, position.direction);
    const valueNative = lastPrice != null ? state.currentQty * lastPrice : null;
    const ccy = instrument.native_currency_code;

    const posAlerts = alertsByPosition.get(position.id) ?? [];
    const plan = exitPlan({
      direction: position.direction,
      last: lastPrice,
      tp1: position.tp1_price,
      tp1Qty: position.tp1_qty_pct,
      tp1Hit: posAlerts.some((a) => a.alert_type === "tp1" && a.status === "triggered"),
      tp1Actioned: transactions.some((t) => t.external_ref === "tp1"),
      tp2: position.tp2_price,
      tp2Qty: position.tp2_qty_pct,
      tp2Hit: posAlerts.some((a) => a.alert_type === "tp2" && a.status === "triggered"),
      tp2Actioned: transactions.some((t) => t.external_ref === "tp2"),
    });

    return {
      position,
      instrument,
      transactions,
      state,
      lastPrice,
      lastPriceSource,
      valueNative,
      valueAud: toAud(valueNative, ccy, fx),
      unrealizedNative,
      unrealizedAud: toAud(unrealizedNative, ccy, fx),
      realizedAud: toAud(state.realizedPnl, ccy, fx),
      dayChangePct: quote ? quote.change_pct : null,
      dayChangeNative,
      dayChangeAud: toAud(dayChangeNative, ccy, fx),
      rail: railGeometry({
        last: lastPrice,
        stop: position.stop_price,
        target: plan.finalTarget ?? position.tp1_price, // rail spans stop -> final target (TP2 if set)
        reference: state.avgEntry,
        direction: position.direction,
      }),
      rr1: riskReward({ avgEntry: state.avgEntry, stop: position.stop_price, target: position.tp1_price }),
      alerts: posAlerts,
      plan,
    };
  });
}

export interface PortfolioTotals {
  totalAud: number;
  unrealizedAud: number;
  dayPnlAud: number;
  costAud: number;
  riskAud: number;
  count: number;
}

// ---------------------------------------------------------------------------
// Portfolio statistics (Stats tab) — aggregates over open AND closed positions
// ---------------------------------------------------------------------------
export interface PortfolioStats {
  marketValueAud: number;
  realizedAud: number;
  unrealizedAud: number;
  totalPnlAud: number;
  realizedProceedsAud: number; // total cash returned by sells ("realized value")
  investedAud: number; // total cost of all buys
  feesAud: number;
  dayPnlAud: number;
  riskAud: number;
  returnPct: number | null; // totalPnl / invested
  openCount: number;
  closedCount: number;
  winRate: number | null; // % of closed positions with realized P&L > 0
  best: { symbol: string; pnlAud: number } | null;
  worst: { symbol: string; pnlAud: number } | null;
  avgRr: number | null;
  byMarket: { market: string; valueAud: number; pct: number }[];
  topPositions: { symbol: string; valueAud: number; pct: number }[];
}

export interface PerfInputs {
  txs: PerfTx[];
  instruments: { id: string; yahooSymbol: string | null; ccy: string }[];
  fxToAud: Record<string, number>;
  firstTradeDate: string | null;
}

function marketOf(inst: Instrument): string {
  if (inst.asset_class === "crypto") return "CRYPTO";
  switch (inst.exchange_mic) {
    case "XASX": return "ASX";
    case "XHKG": return "HK";
    default: return "US";
  }
}

/** Summary stats + the inputs the performance chart needs, in one pass. */
export async function loadPortfolioStats(
  portfolioId: string,
  fx: FxMap,
): Promise<{ stats: PortfolioStats; perf: PerfInputs }> {
  const rows = await listEnrichedPositions(portfolioId, fx, { includeClosed: true });

  let marketValueAud = 0, realizedAud = 0, unrealizedAud = 0, realizedProceedsAud = 0;
  let investedAud = 0, feesAud = 0, dayPnlAud = 0, riskAud = 0;
  let openCount = 0, closedCount = 0, wins = 0;
  let best: { symbol: string; pnlAud: number } | null = null;
  let worst: { symbol: string; pnlAud: number } | null = null;
  const rrs: number[] = [];
  const marketVal = new Map<string, number>();
  const posVals: { symbol: string; valueAud: number }[] = [];

  const txs: PerfTx[] = [];
  const instMap = new Map<string, { id: string; yahooSymbol: string | null; ccy: string }>();
  const ccys = new Set<string>();
  let firstTradeDate: string | null = null;

  for (const r of rows) {
    const ccy = r.instrument.native_currency_code;
    ccys.add(ccy);
    instMap.set(r.instrument.id, { id: r.instrument.id, yahooSymbol: r.instrument.yahoo_symbol, ccy });

    const realized = toAud(r.state.realizedPnl, ccy, fx) ?? 0;
    realizedAud += realized;
    const unreal = r.state.status === "open" ? r.unrealizedAud ?? 0 : 0;
    const posTotal = realized + unreal;
    if (best === null || posTotal > best.pnlAud) best = { symbol: r.instrument.symbol, pnlAud: posTotal };
    if (worst === null || posTotal < worst.pnlAud) worst = { symbol: r.instrument.symbol, pnlAud: posTotal };

    if (r.state.status === "open") {
      openCount++;
      unrealizedAud += unreal;
      marketValueAud += r.valueAud ?? 0;
      dayPnlAud += r.dayChangeAud ?? 0;
      const rpu = riskPerUnit(r.state.avgEntry, r.position.stop_price);
      if (rpu != null && !r.rail.stopHit) riskAud += toAud(rpu * r.state.currentQty, ccy, fx) ?? 0;
      if (r.rr1 != null) rrs.push(r.rr1);
      const mkt = marketOf(r.instrument);
      marketVal.set(mkt, (marketVal.get(mkt) ?? 0) + (r.valueAud ?? 0));
      posVals.push({ symbol: r.instrument.symbol, valueAud: r.valueAud ?? 0 });
    } else {
      closedCount++;
      if (r.state.realizedPnl > 0) wins++;
    }

    for (const t of r.transactions) {
      const tccy = t.trade_currency_code;
      const gross = t.quantity * t.price;
      if (t.side === "buy") investedAud += toAud(gross + (t.fee ?? 0), tccy, fx) ?? 0;
      else realizedProceedsAud += toAud(gross - (t.fee ?? 0), tccy, fx) ?? 0;
      feesAud += toAud(t.fee ?? 0, tccy, fx) ?? 0;
      const d = t.executed_at.slice(0, 10);
      if (firstTradeDate === null || d < firstTradeDate) firstTradeDate = d;
      txs.push({ instrumentId: r.instrument.id, ccy, side: t.side, quantity: t.quantity, price: t.price, fee: t.fee ?? 0, date: d });
    }
  }

  const totalPnlAud = realizedAud + unrealizedAud;
  const byMarket = [...marketVal.entries()]
    .map(([market, valueAud]) => ({ market, valueAud, pct: marketValueAud > 0 ? (valueAud / marketValueAud) * 100 : 0 }))
    .sort((a, b) => b.valueAud - a.valueAud);
  const topPositions = posVals
    .sort((a, b) => b.valueAud - a.valueAud)
    .slice(0, 6)
    .map((p) => ({ ...p, pct: marketValueAud > 0 ? (p.valueAud / marketValueAud) * 100 : 0 }));

  const fxToAud: Record<string, number> = { AUD: 1 };
  for (const c of ccys) fxToAud[c] = toAud(1, c, fx) ?? 1;

  return {
    stats: {
      marketValueAud, realizedAud, unrealizedAud, totalPnlAud, realizedProceedsAud,
      investedAud, feesAud, dayPnlAud, riskAud,
      returnPct: investedAud > 0 ? (totalPnlAud / investedAud) * 100 : null,
      openCount, closedCount,
      winRate: closedCount > 0 ? (wins / closedCount) * 100 : null,
      best, worst,
      avgRr: rrs.length ? rrs.reduce((a, b) => a + b, 0) / rrs.length : null,
      byMarket, topPositions,
    },
    perf: { txs, instruments: [...instMap.values()], fxToAud, firstTradeDate },
  };
}

export function portfolioTotals(rows: EnrichedPosition[], fx: FxMap): PortfolioTotals {
  let totalAud = 0;
  let unrealizedAud = 0;
  let dayPnlAud = 0;
  let costAud = 0;
  let riskAud = 0;
  for (const r of rows) {
    const ccy = r.instrument.native_currency_code;
    totalAud += r.valueAud ?? 0;
    unrealizedAud += r.unrealizedAud ?? 0;
    dayPnlAud += r.dayChangeAud ?? 0;
    costAud += toAud(r.state.costBasis, ccy, fx) ?? 0;
    const rpu = riskPerUnit(r.state.avgEntry, r.position.stop_price);
    if (rpu != null && !r.rail.stopHit) {
      riskAud += toAud(rpu * r.state.currentQty, ccy, fx) ?? 0;
    }
  }
  return { totalAud, unrealizedAud, dayPnlAud, costAud, riskAud, count: rows.length };
}
