// Portfolio math — pure, dependency-free, unit-tested.
//
// The transaction ledger is the source of truth; everything here is DERIVED.
// Average entry uses the MOVING-AVERAGE (average-cost) method: it changes only
// when the position is ADDED to (an opening fill) and is UNCHANGED by a closing
// fill. That makes partial scale-out (close half at TP1, run the rest to TP2)
// fall out naturally — each closing slice realizes P&L against the same avg.
//
// Convention: opening-side fees are folded into cost basis (raise avg entry);
// closing-side fees reduce realized P&L. Fees are assumed already in the
// instrument's native currency (FX handled at the reporting layer, M3).

import type { Direction, Transaction, TxSide } from "../types";

const EPS = 1e-9;

export interface PositionState {
  /** Absolute open quantity (>= 0). */
  currentQty: number;
  /** Moving-average entry per unit, native currency (cost basis incl. opening fees). */
  avgEntry: number;
  /** Realized P&L to date, native currency, net of closing fees. */
  realizedPnl: number;
  /** currentQty * avgEntry, native currency. */
  costBasis: number;
  /** Sum of all fees seen, native currency. */
  totalFees: number;
  status: "open" | "closed";
  /** executed_at of the fill that brought quantity to zero, else null. */
  closedAt: string | null;
}

/** The fill side that ADDS to a position of the given direction. */
export function openingSide(direction: Direction): TxSide {
  return direction === "long" ? "buy" : "sell";
}

function sortChronological(txs: Transaction[]): Transaction[] {
  return [...txs].sort((a, b) => {
    if (a.executed_at < b.executed_at) return -1;
    if (a.executed_at > b.executed_at) return 1;
    // tiebreak by insertion order
    return (a.created_at ?? "").localeCompare(b.created_at ?? "");
  });
}

/**
 * Fold a position's transactions into its derived state.
 * Handles long and short; partial scale-in and scale-out.
 */
export function computePositionState(
  txs: Transaction[],
  direction: Direction,
): PositionState {
  const open = openingSide(direction);
  let qty = 0;
  let avg = 0;
  let realized = 0;
  let fees = 0;
  let closedAt: string | null = null;

  for (const tx of sortChronological(txs)) {
    const fee = tx.fee ?? 0;
    fees += fee;

    if (tx.side === open) {
      // Adding to the position: recompute moving-average cost (incl. fee).
      const newQty = qty + tx.quantity;
      if (newQty > EPS) {
        avg = (qty * avg + tx.quantity * tx.price + fee) / newQty;
      }
      qty = newQty;
      closedAt = null; // re-opened
    } else {
      // Reducing the position: realize against the unchanged average.
      const closeQty = Math.min(tx.quantity, qty);
      const perUnit =
        direction === "long" ? tx.price - avg : avg - tx.price;
      realized += perUnit * closeQty - fee;
      qty -= closeQty;
      if (qty <= EPS) {
        qty = 0;
        closedAt = tx.executed_at;
      }
    }
  }

  const status: "open" | "closed" = qty > EPS ? "open" : "closed";
  return {
    currentQty: qty,
    avgEntry: avg,
    realizedPnl: realized,
    costBasis: qty * avg,
    totalFees: fees,
    status,
    closedAt: status === "closed" ? closedAt : null,
  };
}

/** Unrealized P&L at a given last price, native currency. */
export function unrealizedPnl(
  state: Pick<PositionState, "currentQty" | "avgEntry">,
  lastPrice: number | null | undefined,
  direction: Direction,
): number | null {
  if (lastPrice == null || state.currentQty <= EPS) return null;
  const perUnit =
    direction === "long" ? lastPrice - state.avgEntry : state.avgEntry - lastPrice;
  return perUnit * state.currentQty;
}

export interface RailGeometry {
  /** 0 = at stop, 1 = at target; may fall outside [0,1]. null if not derivable. */
  progress: number | null;
  hasStop: boolean;
  hasTarget: boolean;
  /** true when price is on the losing side of entry. */
  underwater: boolean;
  /** true when target has been reached/exceeded. */
  targetHit: boolean;
  /** true when price is at/through the stop. */
  stopHit: boolean;
}

/**
 * Normalize a position onto its stop→target rail. Self-normalizing: stop maps to
 * 0 and target to 1 regardless of the instrument's price scale, so every rail is
 * directly comparable. `reference` is the entry/avg used to judge underwater.
 */
export function railGeometry(params: {
  last: number | null | undefined;
  stop: number | null | undefined;
  target: number | null | undefined;
  reference: number | null | undefined; // avg entry
  direction: Direction;
}): RailGeometry {
  const { last, stop, target, reference, direction } = params;
  const hasStop = stop != null;
  const hasTarget = target != null;
  const long = direction === "long";

  let progress: number | null = null;
  if (last != null && hasStop && hasTarget && Math.abs(target - stop) > EPS) {
    progress = long
      ? (last - stop) / (target - stop)
      : (stop - last) / (stop - target);
  }

  const underwater =
    last != null && reference != null
      ? long
        ? last < reference
        : last > reference
      : false;

  const targetHit =
    last != null && hasTarget ? (long ? last >= target : last <= target) : false;

  const stopHit =
    last != null && hasStop ? (long ? last <= stop : last >= stop) : false;

  return { progress, hasStop, hasTarget, underwater, targetHit, stopHit };
}

export interface ExitMilestone {
  label: "TP1" | "TP2";
  price: number;
  /** Planned units to sell here (informational — the app never auto-sells). */
  qty: number | null;
  /** Reached: the triggered alert (sticky) OR the live price is at/through it. */
  hit: boolean;
  /** A sale has been logged/confirmed for this target (a tagged exit fill exists). */
  actioned: boolean;
}

export interface ExitPlan {
  milestones: ExitMilestone[]; // the TPs that are set, TP1 then TP2
  finalTarget: number | null; // furthest target price — the rail's far end
  activeTarget: number | null; // the next target not yet reached
  activeLabel: "TP1" | "TP2" | null;
  allHit: boolean; // every set target has been reached
}

/**
 * Build the staged take-profit plan for a position. `tp1Hit`/`tp2Hit` carry the
 * sticky signal (e.g. the alert already triggered) so a milestone stays "done"
 * even if price retraces; price-at-or-through the level also counts as hit.
 */
export function exitPlan(p: {
  direction: Direction;
  last: number | null | undefined;
  tp1: number | null | undefined;
  tp1Qty: number | null | undefined;
  tp1Hit?: boolean;
  tp1Actioned?: boolean;
  tp2: number | null | undefined;
  tp2Qty: number | null | undefined;
  tp2Hit?: boolean;
  tp2Actioned?: boolean;
}): ExitPlan {
  const long = p.direction === "long";
  const reached = (price: number) =>
    p.last != null && (long ? p.last >= price : p.last <= price);

  const milestones: ExitMilestone[] = [];
  if (p.tp1 != null)
    milestones.push({ label: "TP1", price: p.tp1, qty: p.tp1Qty ?? null, hit: !!p.tp1Hit || reached(p.tp1), actioned: !!p.tp1Actioned });
  if (p.tp2 != null)
    milestones.push({ label: "TP2", price: p.tp2, qty: p.tp2Qty ?? null, hit: !!p.tp2Hit || reached(p.tp2), actioned: !!p.tp2Actioned });

  const next = milestones.find((m) => !m.hit) ?? null;
  return {
    milestones,
    finalTarget: p.tp2 ?? p.tp1 ?? null,
    activeTarget: next ? next.price : null,
    activeLabel: next ? next.label : null,
    allHit: milestones.length > 0 && milestones.every((m) => m.hit),
  };
}

/** Risk:reward to a given target, from the average entry. null if not derivable. */
export function riskReward(params: {
  avgEntry: number | null | undefined;
  stop: number | null | undefined;
  target: number | null | undefined;
}): number | null {
  const { avgEntry, stop, target } = params;
  if (avgEntry == null || stop == null || target == null) return null;
  const risk = Math.abs(avgEntry - stop);
  if (risk <= EPS) return null;
  return Math.abs(target - avgEntry) / risk;
}

/** Per-unit risk to the stop (native currency). null if no stop. */
export function riskPerUnit(
  avgEntry: number | null | undefined,
  stop: number | null | undefined,
): number | null {
  if (avgEntry == null || stop == null) return null;
  return Math.abs(avgEntry - stop);
}
