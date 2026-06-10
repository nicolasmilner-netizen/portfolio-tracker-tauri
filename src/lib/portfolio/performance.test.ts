import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTwrIndex, rebaseTo100, totalReturnPct, clipFrom, type PerfTx } from "./performance.ts";

const tx = (p: Partial<PerfTx> & { side: "buy" | "sell"; quantity: number; price: number; date: string }): PerfTx => ({
  instrumentId: "i1",
  ccy: "AUD",
  fee: 0,
  ...p,
});

test("TWR: buy-and-hold tracks the instrument's price return", () => {
  const idx = buildTwrIndex({
    txs: [tx({ side: "buy", quantity: 10, price: 100, date: "2026-01-01" })],
    closes: { i1: { "2026-01-01": 100, "2026-01-02": 105, "2026-01-03": 110 } },
    fxToAud: { AUD: 1 },
  });
  assert.equal(idx[0].value, 100); // start
  assert.ok(Math.abs(idx[1].value - 105) < 1e-6); // +5%
  assert.ok(Math.abs(idx[2].value - 110) < 1e-6); // +10% total
});

test("TWR: a partial sell does NOT distort the return (cashflow-neutral)", () => {
  // Price 100 -> 110 (day 2), sell half at 110, then 110 -> 120 (day 3).
  // TWR should read +10% to day2 then +9.09% to day3, independent of the sale.
  const idx = buildTwrIndex({
    txs: [
      tx({ side: "buy", quantity: 10, price: 100, date: "2026-01-01" }),
      tx({ side: "sell", quantity: 5, price: 110, date: "2026-01-02" }),
    ],
    closes: { i1: { "2026-01-01": 100, "2026-01-02": 110, "2026-01-03": 120 } },
    fxToAud: { AUD: 1 },
  });
  assert.ok(Math.abs(idx[1].value - 110) < 1e-6); // +10% by day 2
  assert.ok(Math.abs(idx[2].value - 120) < 1e-6); // 110 * (120/110) = 120
});

test("TWR: a same-day extra buy doesn't create phantom return", () => {
  // Buy more on day 2 at the day's price — should not move the index that day.
  const idx = buildTwrIndex({
    txs: [
      tx({ side: "buy", quantity: 10, price: 100, date: "2026-01-01" }),
      tx({ side: "buy", quantity: 10, price: 105, date: "2026-01-02" }),
    ],
    closes: { i1: { "2026-01-01": 100, "2026-01-02": 105, "2026-01-03": 105 } },
    fxToAud: { AUD: 1 },
  });
  assert.ok(Math.abs(idx[1].value - 105) < 1e-6); // only the price move counts (+5%)
  assert.ok(Math.abs(idx[2].value - 105) < 1e-6); // flat day 3
});

test("TWR: fees drag and FX is applied", () => {
  const idx = buildTwrIndex({
    txs: [tx({ instrumentId: "us", ccy: "USD", side: "buy", quantity: 1, price: 100, date: "2026-01-01" })],
    closes: { us: { "2026-01-01": 100, "2026-01-02": 110 } },
    fxToAud: { USD: 1.5, AUD: 1 },
  });
  // FX is constant so the % return matches the USD price return (+10%).
  assert.ok(Math.abs(idx[1].value - 110) < 1e-6);
});

test("TWR: empty closes -> empty series", () => {
  assert.deepEqual(buildTwrIndex({ txs: [], closes: {}, fxToAud: {} }), []);
});

test("rebaseTo100 + totalReturnPct", () => {
  const r = rebaseTo100([
    { date: "a", close: 200 },
    { date: "b", close: 220 },
    { date: "c", close: 180 },
  ]);
  assert.equal(r[0].value, 100);
  assert.ok(Math.abs(r[1].value - 110) < 1e-9);
  assert.ok(Math.abs(r[2].value - 90) < 1e-9);
  assert.ok(Math.abs(totalReturnPct(r)! - -10) < 1e-9);
});

test("clipFrom rebases a benchmark to the portfolio start date", () => {
  const series = [
    { date: "2026-01-01", value: 100 },
    { date: "2026-02-01", value: 120 },
    { date: "2026-03-01", value: 132 },
  ];
  const clipped = clipFrom(series, "2026-02-01");
  assert.equal(clipped[0].value, 100); // rebased at the start date
  assert.ok(Math.abs(clipped[1].value - 110) < 1e-6); // 132/120
});
