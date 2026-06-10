import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computePositionState,
  unrealizedPnl,
  railGeometry,
  riskReward,
  exitPlan,
} from "./compute";
import type { Transaction, TxSide } from "../types";

test("exitPlan: working toward TP1 — TP1 is the active target, nothing hit", () => {
  const p = exitPlan({ direction: "long", last: 105, tp1: 110, tp1Qty: 50, tp2: 120, tp2Qty: 50 });
  assert.equal(p.activeLabel, "TP1");
  assert.equal(p.activeTarget, 110);
  assert.equal(p.finalTarget, 120);
  assert.equal(p.allHit, false);
  assert.equal(p.milestones[0].hit, false);
});

test("exitPlan: TP1 hit by price, TP2 pending — active flips to TP2, not allHit", () => {
  const p = exitPlan({ direction: "long", last: 112, tp1: 110, tp1Qty: 50, tp2: 120, tp2Qty: 50 });
  assert.equal(p.milestones[0].hit, true); // TP1 reached
  assert.equal(p.milestones[1].hit, false);
  assert.equal(p.activeLabel, "TP2");
  assert.equal(p.activeTarget, 120);
  assert.equal(p.allHit, false);
});

test("exitPlan: hit is sticky — TP1 stays done even after price retraces below it", () => {
  const p = exitPlan({ direction: "long", last: 108, tp1: 110, tp1Qty: 50, tp1Hit: true, tp2: 120, tp2Qty: 50 });
  assert.equal(p.milestones[0].hit, true); // sticky via the triggered-alert signal
  assert.equal(p.activeLabel, "TP2");
});

test("exitPlan: both targets hit -> allHit, no active target", () => {
  const p = exitPlan({ direction: "long", last: 125, tp1: 110, tp1Qty: 50, tp2: 120, tp2Qty: 50 });
  assert.equal(p.allHit, true);
  assert.equal(p.activeTarget, null);
  assert.equal(p.activeLabel, null);
});

test("exitPlan: TP1 only — final target is TP1; hitting it is allHit", () => {
  const pending = exitPlan({ direction: "long", last: 100, tp1: 110, tp1Qty: null, tp2: null, tp2Qty: null });
  assert.equal(pending.finalTarget, 110);
  assert.equal(pending.allHit, false);
  const done = exitPlan({ direction: "long", last: 111, tp1: 110, tp1Qty: null, tp2: null, tp2Qty: null });
  assert.equal(done.allHit, true);
});

test("exitPlan: short direction — reached when price falls to/through the target", () => {
  const p = exitPlan({ direction: "short", last: 95, tp1: 96, tp1Qty: 10, tp2: 90, tp2Qty: 10 });
  assert.equal(p.milestones[0].hit, true); // short TP1 reached (price <= 96)
  assert.equal(p.activeLabel, "TP2");
});

test("exitPlan: actioned flag reflects a logged sale, independent of hit/active", () => {
  const p = exitPlan({
    direction: "long", last: 112,
    tp1: 110, tp1Qty: 50, tp1Actioned: true,
    tp2: 120, tp2Qty: 50,
  });
  assert.equal(p.milestones[0].hit, true);
  assert.equal(p.milestones[0].actioned, true); // sale logged
  assert.equal(p.milestones[1].actioned, false);
  assert.equal(p.activeLabel, "TP2"); // active still driven by price, not by actioned
});

test("exitPlan: no targets set -> empty plan, not allHit", () => {
  const p = exitPlan({ direction: "long", last: 100, tp1: null, tp1Qty: null, tp2: null, tp2Qty: null });
  assert.equal(p.milestones.length, 0);
  assert.equal(p.allHit, false);
  assert.equal(p.finalTarget, null);
});

let seq = 0;
function tx(p: {
  side: TxSide;
  quantity: number;
  price: number;
  executed_at: string;
  fee?: number;
}): Transaction {
  seq += 1;
  return {
    id: `t${seq}`,
    position_id: "pos",
    portfolio_id: "pf",
    side: p.side,
    quantity: p.quantity,
    price: p.price,
    fee: p.fee ?? 0,
    fee_currency_code: null,
    trade_currency_code: "USD",
    executed_at: p.executed_at,
    fx_rate_to_aud: null,
    external_ref: null,
    content_hash: null,
    note: null,
    created_at: p.executed_at,
  };
}
const near = (a: number, b: number, eps = 1e-6) =>
  assert.ok(Math.abs(a - b) < eps, `expected ${a} ≈ ${b}`);

test("scale-in averages cost; avg entry is unchanged by a closing fill", () => {
  const buys = [
    tx({ side: "buy", quantity: 0.3, price: 58000, executed_at: "2026-06-01T00:00:00Z" }),
    tx({ side: "buy", quantity: 0.2, price: 63000, executed_at: "2026-06-02T00:00:00Z" }),
  ];
  const afterBuys = computePositionState(buys, "long");
  near(afterBuys.avgEntry, 60000); // (0.3*58000 + 0.2*63000) / 0.5
  near(afterBuys.currentQty, 0.5);
  assert.equal(afterBuys.status, "open");

  // TP1: sell half at 70000.
  const afterTp1 = computePositionState(
    [...buys, tx({ side: "sell", quantity: 0.25, price: 70000, executed_at: "2026-06-03T00:00:00Z" })],
    "long",
  );
  near(afterTp1.avgEntry, 60000); // UNCHANGED by the sell
  near(afterTp1.currentQty, 0.25);
  near(afterTp1.realizedPnl, 2500); // (70000-60000)*0.25
  assert.equal(afterTp1.status, "open");
});

test("full scale-out (TP1 then TP2) closes the position with correct realized P&L", () => {
  const txs = [
    tx({ side: "buy", quantity: 0.3, price: 58000, executed_at: "2026-06-01T00:00:00Z" }),
    tx({ side: "buy", quantity: 0.2, price: 63000, executed_at: "2026-06-02T00:00:00Z" }),
    tx({ side: "sell", quantity: 0.25, price: 70000, executed_at: "2026-06-03T00:00:00Z" }),
    tx({ side: "sell", quantity: 0.25, price: 85000, executed_at: "2026-06-04T00:00:00Z" }),
  ];
  const s = computePositionState(txs, "long");
  near(s.currentQty, 0);
  near(s.realizedPnl, 2500 + 6250); // (70k-60k)*.25 + (85k-60k)*.25
  assert.equal(s.status, "closed");
  assert.equal(s.closedAt, "2026-06-04T00:00:00Z");
});

test("unrealized P&L uses the constant average entry", () => {
  const s = { currentQty: 0.25, avgEntry: 60000 };
  near(unrealizedPnl(s, 70200, "long")!, 2550); // (70200-60000)*0.25
  assert.equal(unrealizedPnl(s, null, "long"), null);
});

test("short position: realized P&L inverts and closes correctly", () => {
  const txs = [
    tx({ side: "sell", quantity: 1, price: 100, executed_at: "2026-06-01T00:00:00Z" }), // open short
    tx({ side: "buy", quantity: 0.4, price: 90, executed_at: "2026-06-02T00:00:00Z" }), // cover part at profit
    tx({ side: "buy", quantity: 0.6, price: 110, executed_at: "2026-06-03T00:00:00Z" }), // cover rest at loss
  ];
  const s = computePositionState(txs, "short");
  near(s.avgEntry, 100);
  near(s.currentQty, 0);
  near(s.realizedPnl, 4 + -6); // (100-90)*0.4 + (100-110)*0.6
  assert.equal(s.status, "closed");
  // unrealized for an open short
  near(unrealizedPnl({ currentQty: 1, avgEntry: 100 }, 90, "short")!, 10);
});

test("fees: opening fee raises cost basis, closing fee reduces realized", () => {
  const open = computePositionState(
    [tx({ side: "buy", quantity: 1, price: 100, fee: 10, executed_at: "2026-06-01T00:00:00Z" })],
    "long",
  );
  near(open.avgEntry, 110); // (100 + 10 fee) / 1
  near(open.totalFees, 10);

  const closed = computePositionState(
    [
      tx({ side: "buy", quantity: 1, price: 100, fee: 10, executed_at: "2026-06-01T00:00:00Z" }),
      tx({ side: "sell", quantity: 1, price: 120, fee: 5, executed_at: "2026-06-02T00:00:00Z" }),
    ],
    "long",
  );
  near(closed.realizedPnl, 5); // (120-110)*1 - 5 fee
  assert.equal(closed.status, "closed");
});

test("transactions out of order are folded chronologically", () => {
  const s = computePositionState(
    [
      tx({ side: "sell", quantity: 0.25, price: 70000, executed_at: "2026-06-03T00:00:00Z" }),
      tx({ side: "buy", quantity: 0.2, price: 63000, executed_at: "2026-06-02T00:00:00Z" }),
      tx({ side: "buy", quantity: 0.3, price: 58000, executed_at: "2026-06-01T00:00:00Z" }),
    ],
    "long",
  );
  near(s.avgEntry, 60000);
  near(s.realizedPnl, 2500);
});

test("railGeometry: long position normalizes stop→target to 0..1", () => {
  const g = railGeometry({ last: 2.86, stop: 2.2, target: 3.4, reference: 2.45, direction: "long" });
  near(g.progress!, (2.86 - 2.2) / (3.4 - 2.2)); // ~0.55
  assert.equal(g.hasStop, true);
  assert.equal(g.hasTarget, true);
  assert.equal(g.underwater, false);
  assert.equal(g.targetHit, false);
  assert.equal(g.stopHit, false);
});

test("railGeometry: underwater + stop hit flags (long)", () => {
  const g = railGeometry({ last: 2.1, stop: 2.2, target: 3.4, reference: 2.45, direction: "long" });
  assert.equal(g.underwater, true);
  assert.equal(g.stopHit, true); // 2.10 <= 2.20
});

test("railGeometry: short position inverts orientation", () => {
  const g = railGeometry({ last: 90, stop: 110, target: 70, reference: 100, direction: "short" });
  near(g.progress!, (110 - 90) / (110 - 70)); // 0.5
  assert.equal(g.underwater, false); // 90 < 100 entry is good for a short
});

test("railGeometry: open-ended (no target) yields null progress", () => {
  const g = railGeometry({ last: 40.1, stop: 38.5, target: null, reference: 41.8, direction: "long" });
  assert.equal(g.progress, null);
  assert.equal(g.hasTarget, false);
  assert.equal(g.hasStop, true);
});

test("riskReward computes reward-over-risk from the average entry", () => {
  near(riskReward({ avgEntry: 2.45, stop: 2.2, target: 3.4 })!, 0.95 / 0.25); // 3.8
  assert.equal(riskReward({ avgEntry: 2.45, stop: 2.45, target: 3.4 }), null); // zero risk
  assert.equal(riskReward({ avgEntry: 2.45, stop: null, target: 3.4 }), null);
});
