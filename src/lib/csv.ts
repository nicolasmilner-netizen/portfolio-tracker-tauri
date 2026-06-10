// Pure CSV → canonical-trade mapping (M7). No DB, no PapaParse here — this layer
// takes already-parsed rows (arrays of string cells + headers) plus a column map
// and produces validated trades or per-row errors. Kept pure so it's fully unit
// tested; the dialog does the file reading + PapaParse, repo does the inserts.

import type { Market } from "./repo";
import type { TxSide } from "./types";

export type CanonField = "date" | "symbol" | "market" | "side" | "quantity" | "price" | "fee";

/** canonical field -> the CSV header it's mapped to (undefined = unmapped). */
export type ColumnMap = Partial<Record<CanonField, string>>;

export type DateFormat = "DMY" | "MDY" | "YMD" | "ISO";

export const REQUIRED_FIELDS: CanonField[] = ["date", "symbol", "side", "quantity", "price"];
export const ALL_FIELDS: CanonField[] = ["date", "symbol", "market", "side", "quantity", "price", "fee"];

export interface MapOptions {
  dateFormat: DateFormat;
  defaultMarket: Market; // used when there's no market column or it's unrecognized
  portfolioId: string; // scopes the dedup hash so identical trades in two books both import
}

export interface ParsedTrade {
  symbol: string;
  market: Market;
  side: TxSide;
  quantity: number;
  price: number;
  fee: number;
  executedAt: string; // ISO-8601 UTC
  contentHash: string; // dedup key (collision-free: it's the normalized record itself)
}

export interface RowError {
  row: number; // 1-based data row (excludes header)
  message: string;
}

export interface MapResult {
  trades: ParsedTrade[];
  errors: RowError[];
}

// --- normalizers ---------------------------------------------------------

const MARKET_ALIASES: Record<string, Market> = {
  US: "US", USA: "US", NASDAQ: "US", NYSE: "US", NYSEARCA: "US", ARCA: "US", AMEX: "US", BATS: "US", OTC: "US",
  ASX: "ASX", AU: "ASX", AUS: "ASX", AUSTRALIA: "ASX", XASX: "ASX",
  HK: "HK", HKEX: "HK", SEHK: "HK", HKG: "HK", XHKG: "HK",
  CRYPTO: "CRYPTO", CRYPTOCURRENCY: "CRYPTO", COIN: "CRYPTO", COINBASE: "CRYPTO", BINANCE: "CRYPTO", KRAKEN: "CRYPTO",
};

export function normalizeMarket(raw: string | undefined, fallback: Market): Market {
  if (!raw) return fallback;
  return MARKET_ALIASES[raw.trim().toUpperCase()] ?? fallback;
}

export function normalizeSide(raw: string | undefined): TxSide | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (["buy", "b", "bought", "purchase"].includes(s)) return "buy";
  if (["sell", "s", "sold", "sale"].includes(s)) return "sell";
  return null;
}

/** Parse a number from a cell: strips currency symbols, thousands separators and
 *  spaces; treats (123) as -123. Returns null if not a finite number. */
export function parseNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (s === "") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$£€¥,\s]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) {
    neg = true;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d+$/.test(s)) return null;
  const v = parseFloat(s);
  if (!isFinite(v)) return null;
  return neg ? -v : v;
}

/** Parse a date cell to ISO-8601 UTC using the chosen format. Accepts an optional
 *  trailing time (HH:MM[:SS]); date-only becomes midnight UTC. Returns null if invalid. */
export function parseDate(raw: string | undefined, fmt: DateFormat): string | null {
  if (raw == null) return null;
  const s = raw.trim();
  if (s === "") return null;

  if (fmt === "ISO") {
    // Accept ONLY genuine ISO-8601 — never delegate to `new Date`'s permissive
    // local-time/MDY parsing (which silently misreads slash dates). A timezone-naive
    // time is treated as UTC (append Z); an explicit Z/offset is honored.
    const m = s.match(
      /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?)?$/,
    );
    if (!m) return null;
    const [, date, time, tz] = m;
    const d = new Date(time ? `${date}T${time}${tz ?? "Z"}` : `${date}T00:00:00.000Z`);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }

  const [datePart, timePart] = s.split(/[ T]/, 2);
  const parts = datePart.split(/[\/\-.]/).map((p) => parseInt(p, 10));
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return null;

  let y: number, m: number, d: number;
  if (fmt === "DMY") [d, m, y] = parts;
  else if (fmt === "MDY") [m, d, y] = parts;
  else [y, m, d] = parts; // YMD
  if (y < 100) y += 2000;
  if (y < 1900 || y > 2100) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;

  let hh = 0, mi = 0, ss = 0;
  if (timePart) {
    const t = timePart.split(":").map((p) => parseInt(p, 10));
    if (t.some((n) => isNaN(n))) return null;
    [hh, mi, ss] = [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0];
    if (hh > 23 || mi > 59 || ss > 59) return null;
  }
  const ms = Date.UTC(y, m - 1, d, hh, mi, ss);
  const dt = new Date(ms);
  // round-trip guard against overflow (e.g. 31/02 rolling into March)
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString();
}

function recordKey(t: Omit<ParsedTrade, "contentHash">, portfolioId: string): string {
  return [portfolioId, `${t.market}:${t.symbol}`, t.side, t.quantity, t.price, t.fee, t.executedAt].join("|");
}

/**
 * Dedup key. `occurrence` distinguishes genuinely-identical fills WITHIN one import
 * (e.g. two same-day, same-price partial executions of one order) so they don't
 * collapse to a single transaction — while re-importing the SAME file stays a no-op,
 * because the occurrences line up 0,1,2… both times. mapRows assigns the occurrence.
 */
export function contentHash(t: Omit<ParsedTrade, "contentHash">, portfolioId: string, occurrence = 0): string {
  return `${recordKey(t, portfolioId)}|#${occurrence}`;
}

// --- mapping -------------------------------------------------------------

function cell(row: Record<string, string>, map: ColumnMap, field: CanonField): string | undefined {
  const header = map[field];
  return header ? row[header] : undefined;
}

export function mapRow(
  row: Record<string, string>,
  map: ColumnMap,
  opts: MapOptions,
): { ok: true; trade: ParsedTrade } | { ok: false; message: string } {
  const symbol = (cell(row, map, "symbol") ?? "").trim().toUpperCase();
  if (!symbol) return { ok: false, message: "missing symbol" };

  const side = normalizeSide(cell(row, map, "side"));
  if (!side) return { ok: false, message: `unrecognized side "${cell(row, map, "side") ?? ""}"` };

  const quantity = parseNumber(cell(row, map, "quantity"));
  if (quantity == null || quantity <= 0) return { ok: false, message: "quantity must be a number > 0" };

  const price = parseNumber(cell(row, map, "price"));
  if (price == null || price <= 0) return { ok: false, message: "price must be a number > 0" };

  const feeRaw = cell(row, map, "fee");
  const fee = feeRaw == null || feeRaw.trim() === "" ? 0 : parseNumber(feeRaw);
  if (fee == null || fee < 0) return { ok: false, message: "fee must be a number >= 0" };

  const executedAt = parseDate(cell(row, map, "date"), opts.dateFormat);
  if (!executedAt) return { ok: false, message: `unparseable date "${cell(row, map, "date") ?? ""}"` };

  // When a market column is mapped and the cell is non-empty, an unrecognized value
  // is an error — don't silently coerce it to the default (which would pick the wrong
  // currency/exchange/price-feed). Only fall back when unmapped or blank.
  const marketRaw = cell(row, map, "market");
  let market: Market;
  if (map.market && marketRaw != null && marketRaw.trim() !== "") {
    const norm = MARKET_ALIASES[marketRaw.trim().toUpperCase()];
    if (!norm) return { ok: false, message: `unrecognized market "${marketRaw.trim()}"` };
    market = norm;
  } else {
    market = opts.defaultMarket;
  }

  const base = { symbol, market, side, quantity, price, fee, executedAt };
  return { ok: true, trade: { ...base, contentHash: contentHash(base, opts.portfolioId) } };
}

export function mapRows(rows: Record<string, string>[], map: ColumnMap, opts: MapOptions): MapResult {
  const trades: ParsedTrade[] = [];
  const errors: RowError[] = [];
  const seen = new Map<string, number>(); // base key -> count, for the occurrence index
  rows.forEach((row, i) => {
    const r = mapRow(row, map, opts);
    if (!r.ok) {
      errors.push({ row: i + 1, message: r.message });
      return;
    }
    const key = recordKey(r.trade, opts.portfolioId);
    const occ = seen.get(key) ?? 0;
    seen.set(key, occ + 1);
    r.trade.contentHash = contentHash(r.trade, opts.portfolioId, occ);
    trades.push(r.trade);
  });
  return { trades, errors };
}

/** Required fields that haven't been mapped yet — drives the "ready to import" gate. */
export function unmappedRequired(map: ColumnMap): CanonField[] {
  return REQUIRED_FIELDS.filter((f) => !map[f]);
}
