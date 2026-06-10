// Pure performance reconstruction for the Stats tab.
//
// Builds a TIME-WEIGHTED RETURN (TWR) index for the portfolio from its transaction
// ledger + per-instrument daily closes, so it's directly comparable to a
// benchmark's price-return index (both rebased to 100). TWR neutralises the timing
// of your buys/sells (cashflows), which is what makes "me vs the index" fair.
//
// Daily sub-period return: r = (EMV − BMV − CF) / BMV, where BMV = prior day's
// market value, EMV = today's market value (after today's trades, at today's
// close), CF = net contribution today (a buy adds capital +, a sell removes −).
// Index_today = Index_yesterday × (1 + r). FX is approximated at current rates —
// fine for a *relative* performance view.

const EPS = 1e-6;

export interface PerfTx {
  instrumentId: string;
  ccy: string; // native currency
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fee: number;
  date: string; // YYYY-MM-DD
}

export interface PerfPoint {
  date: string; // YYYY-MM-DD
  value: number; // index, 100 = start
}

export interface TwrInput {
  txs: PerfTx[];
  /** instrumentId -> { 'YYYY-MM-DD' -> close (native currency) }. */
  closes: Record<string, Record<string, number>>;
  /** currency code -> units of AUD per 1 unit (AUD -> 1). */
  fxToAud: Record<string, number>;
}

/** Reconstruct the portfolio's TWR index (rebased to 100 at the first holding). */
export function buildTwrIndex(input: TwrInput): PerfPoint[] {
  const { txs, closes, fxToAud } = input;
  const fx = (ccy: string) => fxToAud[ccy] ?? 1;

  const instrumentIds = Object.keys(closes);
  const ccyOf: Record<string, string> = {};
  for (const t of txs) ccyOf[t.instrumentId] = t.ccy;

  // Date axis = the union of every close date we have, ascending.
  const dateSet = new Set<string>();
  for (const id of instrumentIds) for (const d of Object.keys(closes[id])) dateSet.add(d);
  const dates = [...dateSet].sort();
  if (dates.length === 0) return [];

  // Transactions bucketed and applied in date order (a fill on a non-trading day
  // lands on the next axis date).
  const sortedTx = [...txs].sort((a, b) => a.date.localeCompare(b.date));
  let txIdx = 0;

  const qty: Record<string, number> = {};
  const lastClose: Record<string, number> = {};

  const out: PerfPoint[] = [];
  let index = 100;
  let prevMv = 0;
  let started = false;

  for (const date of dates) {
    // Apply every fill up to and including this axis date.
    let cf = 0; // net contribution today, AUD (buy +, sell −)
    while (txIdx < sortedTx.length && sortedTx[txIdx].date <= date) {
      const t = sortedTx[txIdx++];
      const rate = fx(t.ccy);
      const gross = t.quantity * t.price;
      if (t.side === "buy") {
        qty[t.instrumentId] = (qty[t.instrumentId] ?? 0) + t.quantity;
        cf += (gross + (t.fee ?? 0)) * rate;
      } else {
        qty[t.instrumentId] = (qty[t.instrumentId] ?? 0) - t.quantity;
        cf -= (gross - (t.fee ?? 0)) * rate;
      }
    }

    // Today's market value at today's (forward-filled) closes.
    let mv = 0;
    for (const id of instrumentIds) {
      const c = closes[id][date];
      if (c != null) lastClose[id] = c;
      const q = qty[id] ?? 0;
      if (Math.abs(q) > EPS && lastClose[id] != null) mv += q * lastClose[id] * fx(ccyOf[id] ?? "AUD");
    }

    if (prevMv > EPS) {
      const r = (mv - prevMv - cf) / prevMv;
      index *= 1 + r;
    }
    if (!started && (Math.abs(mv) > EPS || Math.abs(cf) > EPS)) started = true;
    if (started) out.push({ date, value: index });
    prevMv = mv;
  }
  return out;
}

/** Rebase a close series to 100 at its first point (for benchmark lines). */
export function rebaseTo100(series: { date: string; close: number }[]): PerfPoint[] {
  if (series.length === 0) return [];
  const base = series[0].close;
  if (!(base > 0)) return [];
  return series.map((p) => ({ date: p.date, value: (p.close / base) * 100 }));
}

/** Total return % over a rebased-to-100 series (last value − 100). */
export function totalReturnPct(series: PerfPoint[]): number | null {
  if (series.length === 0) return null;
  return series[series.length - 1].value - 100;
}

/** Keep only points on/after a start date (and rebase a benchmark to that start). */
export function clipFrom(series: PerfPoint[], startDate: string | null): PerfPoint[] {
  if (!startDate) return series;
  const clipped = series.filter((p) => p.date >= startDate);
  if (clipped.length === 0) return [];
  const base = clipped[0].value;
  return clipped.map((p) => ({ date: p.date, value: (p.value / base) * 100 }));
}
