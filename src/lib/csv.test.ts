import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseNumber,
  parseDate,
  normalizeMarket,
  normalizeSide,
  contentHash,
  mapRow,
  mapRows,
  unmappedRequired,
  type ColumnMap,
  type MapOptions,
} from "./csv.ts";

test("parseNumber strips currency, thousands, and handles parens-negative", () => {
  assert.equal(parseNumber("1,234.50"), 1234.5);
  assert.equal(parseNumber("$2,000"), 2000);
  assert.equal(parseNumber(" 12.5 "), 12.5);
  assert.equal(parseNumber("(300)"), -300);
  assert.equal(parseNumber("-4.2"), -4.2);
  assert.equal(parseNumber(""), null);
  assert.equal(parseNumber("abc"), null);
  assert.equal(parseNumber(undefined), null);
});

test("parseDate handles DMY/MDY/YMD/ISO and rejects invalid", () => {
  assert.equal(parseDate("09/06/2026", "DMY"), "2026-06-09T00:00:00.000Z");
  assert.equal(parseDate("06/09/2026", "MDY"), "2026-06-09T00:00:00.000Z");
  assert.equal(parseDate("2026-06-09", "YMD"), "2026-06-09T00:00:00.000Z");
  assert.equal(parseDate("2026-06-09", "ISO"), "2026-06-09T00:00:00.000Z");
  assert.equal(parseDate("2026-06-09T14:30:00Z", "ISO"), "2026-06-09T14:30:00.000Z");
  // with trailing time
  assert.equal(parseDate("09/06/2026 14:30", "DMY"), "2026-06-09T14:30:00.000Z");
  // 2-digit year
  assert.equal(parseDate("09/06/26", "DMY"), "2026-06-09T00:00:00.000Z");
  // overflow / invalid
  assert.equal(parseDate("31/02/2026", "DMY"), null);
  assert.equal(parseDate("13/13/2026", "DMY"), null);
  assert.equal(parseDate("notadate", "DMY"), null);
  assert.equal(parseDate("", "ISO"), null);
});

test("DMY vs MDY disambiguation matters for days <= 12", () => {
  // 06/09 is 9 Jun under DMY but 6 Sep under MDY — the explicit format decides
  assert.equal(parseDate("06/09/2026", "DMY"), "2026-09-06T00:00:00.000Z");
  assert.equal(parseDate("06/09/2026", "MDY"), "2026-06-09T00:00:00.000Z");
});

test("normalizeMarket maps aliases and falls back", () => {
  assert.equal(normalizeMarket("NASDAQ", "US"), "US");
  assert.equal(normalizeMarket("asx", "US"), "ASX");
  assert.equal(normalizeMarket("HKEX", "US"), "HK");
  assert.equal(normalizeMarket("coinbase", "US"), "CRYPTO");
  assert.equal(normalizeMarket("???", "ASX"), "ASX"); // unknown -> fallback
  assert.equal(normalizeMarket(undefined, "HK"), "HK"); // no column -> fallback
});

test("normalizeSide accepts common variants", () => {
  assert.equal(normalizeSide("BUY"), "buy");
  assert.equal(normalizeSide("b"), "buy");
  assert.equal(normalizeSide("Sold"), "sell");
  assert.equal(normalizeSide("S"), "sell");
  assert.equal(normalizeSide("hold"), null);
  assert.equal(normalizeSide(undefined), null);
});

const MAP: ColumnMap = {
  date: "Date",
  symbol: "Ticker",
  market: "Exchange",
  side: "Action",
  quantity: "Qty",
  price: "Price",
  fee: "Brokerage",
};
const OPTS: MapOptions = { dateFormat: "DMY", defaultMarket: "ASX", portfolioId: "pf-1" };

test("mapRow produces a valid trade", () => {
  const r = mapRow(
    { Date: "09/06/2026", Ticker: "bhp", Exchange: "ASX", Action: "Buy", Qty: "100", Price: "40.50", Brokerage: "9.50" },
    MAP,
    OPTS,
  );
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(
      { ...r.trade, contentHash: undefined },
      {
        symbol: "BHP", market: "ASX", side: "buy", quantity: 100, price: 40.5, fee: 9.5,
        executedAt: "2026-06-09T00:00:00.000Z", contentHash: undefined,
      },
    );
  }
});

test("mapRow fee defaults to 0 when blank/unmapped", () => {
  const r = mapRow({ Date: "2026-06-09", Ticker: "AAPL", Action: "buy", Qty: "5", Price: "200" }, { ...MAP, fee: undefined, market: undefined, date: "Date" }, { ...OPTS, dateFormat: "ISO", defaultMarket: "US" });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.trade.fee, 0);
    assert.equal(r.trade.market, "US"); // fell back to default
  }
});

test("mapRow rejects bad rows with messages", () => {
  const bad = (row: Record<string, string>) => mapRow(row, MAP, OPTS) as { ok: false; message: string };
  assert.match(bad({ Date: "09/06/2026", Ticker: "", Action: "buy", Qty: "1", Price: "1" }).message, /symbol/);
  assert.match(bad({ Date: "09/06/2026", Ticker: "X", Action: "hodl", Qty: "1", Price: "1" }).message, /side/);
  assert.match(bad({ Date: "09/06/2026", Ticker: "X", Action: "buy", Qty: "0", Price: "1" }).message, /quantity/);
  assert.match(bad({ Date: "09/06/2026", Ticker: "X", Action: "buy", Qty: "1", Price: "-1" }).message, /price/);
  assert.match(bad({ Date: "bad", Ticker: "X", Action: "buy", Qty: "1", Price: "1" }).message, /date/);
});

test("contentHash is deterministic, portfolio-scoped, and field-sensitive", () => {
  const base = { symbol: "BHP", market: "ASX" as const, side: "buy" as const, quantity: 100, price: 40.5, fee: 9.5, executedAt: "2026-06-09T00:00:00.000Z" };
  assert.equal(contentHash(base, "pf-1"), contentHash(base, "pf-1")); // deterministic
  assert.notEqual(contentHash(base, "pf-1"), contentHash(base, "pf-2")); // per-portfolio
  assert.notEqual(contentHash(base, "pf-1"), contentHash({ ...base, price: 41 }, "pf-1")); // field-sensitive
});

test("mapRows splits trades from errors with 1-based row numbers", () => {
  const rows = [
    { Date: "09/06/2026", Ticker: "BHP", Action: "buy", Qty: "100", Price: "40" },
    { Date: "bad", Ticker: "CBA", Action: "buy", Qty: "10", Price: "100" }, // row 2 -> error
    { Date: "10/06/2026", Ticker: "CBA", Action: "sell", Qty: "5", Price: "110" },
  ];
  const { trades, errors } = mapRows(rows, MAP, OPTS);
  assert.equal(trades.length, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].row, 2);
});

test("unmappedRequired reports missing required fields", () => {
  assert.deepEqual(unmappedRequired({ symbol: "S", side: "A", quantity: "Q", price: "P" }).sort(), ["date"]);
  assert.deepEqual(unmappedRequired(MAP), []);
});

// --- review fixes (M7.8) -------------------------------------------------

test("ISO format is strict: rejects slash/locale dates; naive time is UTC; offset honored", () => {
  assert.equal(parseDate("06/09/2026", "ISO"), null); // was silently misparsed by new Date()
  assert.equal(parseDate("2026-6-9", "ISO"), null); // unpadded not real ISO
  assert.equal(parseDate("2026-06-09T14:30:00", "ISO"), "2026-06-09T14:30:00.000Z"); // naive -> UTC
  assert.equal(parseDate("2026-06-09 14:30", "ISO"), "2026-06-09T14:30:00.000Z"); // space separator -> UTC
  assert.equal(parseDate("2026-06-09T14:30:00+10:00", "ISO"), "2026-06-09T04:30:00.000Z"); // offset honored
  assert.equal(parseDate("2026-06-09T14:30:00Z", "ISO"), "2026-06-09T14:30:00.000Z");
});

test("parseDate rejects out-of-range time and implausible years", () => {
  assert.equal(parseDate("09/06/2026 12:99", "DMY"), null); // minutes overflow
  assert.equal(parseDate("09/06/2026 25:00", "DMY"), null); // hours overflow
  assert.equal(parseDate("09/06/2026 12:30:75", "DMY"), null); // seconds overflow
  assert.equal(parseDate("09/06/20260", "DMY"), null); // 5-digit typo year
  assert.equal(parseDate("09/06/1850", "DMY"), null); // implausible year
  assert.equal(parseDate("09/06/2026 09:30:00", "DMY"), "2026-06-09T09:30:00.000Z"); // valid time still works
});

test("parseNumber accepts a leading +", () => {
  assert.equal(parseNumber("+5.00"), 5);
  assert.equal(parseNumber("+1,200"), 1200);
});

test("mapRow rejects an unrecognized MAPPED market, but falls back when unmapped/blank", () => {
  const bad = mapRow(
    { Date: "09/06/2026", Ticker: "VOD", Exchange: "LSE", Action: "buy", Qty: "10", Price: "0.75" },
    MAP,
    OPTS,
  ) as { ok: false; message: string };
  assert.equal(bad.ok, false);
  assert.match(bad.message, /market/i);
  const blank = mapRow(
    { Date: "09/06/2026", Ticker: "VOD", Exchange: "", Action: "buy", Qty: "10", Price: "0.75" },
    MAP,
    OPTS,
  );
  assert.equal(blank.ok, true);
  if (blank.ok) assert.equal(blank.trade.market, "ASX"); // blank cell -> default
});

test("mapRows: identical same-day fills get distinct hashes, but re-import lines up (idempotent)", () => {
  const row = { Date: "09/06/2026", Ticker: "BHP", Exchange: "ASX", Action: "buy", Qty: "100", Price: "40.50", Brokerage: "9.50" };
  const first = mapRows([{ ...row }, { ...row }], MAP, OPTS);
  assert.equal(first.trades.length, 2);
  assert.notEqual(first.trades[0].contentHash, first.trades[1].contentHash); // both genuinely import
  const second = mapRows([{ ...row }, { ...row }], MAP, OPTS); // same file again
  assert.equal(second.trades[0].contentHash, first.trades[0].contentHash); // occurrences line up
  assert.equal(second.trades[1].contentHash, first.trades[1].contentHash); // -> re-import is a no-op
});
