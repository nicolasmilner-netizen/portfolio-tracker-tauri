import { useState } from "react";
import * as repo from "../lib/repo";
import type { EnrichedPosition } from "../lib/repo";
import { fmtQty } from "../lib/format";

const num = (s: string): number | null => {
  const v = parseFloat(s);
  return s.trim() === "" || !isFinite(v) ? null : v;
};
const todayStr = () => new Date().toISOString().slice(0, 10);

const LEVEL_LABEL = { tp1: "TP1", tp2: "TP2", stop: "Stop" } as const;

/**
 * Confirm the real fill behind a hit alert. Pre-fills the planned size + the
 * trigger price; the user adjusts to the actual fill and it's logged as a tagged
 * sell (TP1/TP2/stop). Closing side follows the position's direction.
 */
export function ConfirmSaleDialog({
  row,
  level,
  defaultPrice,
  onClose,
  onDone,
}: {
  row: EnrichedPosition;
  level: "tp1" | "tp2" | "stop";
  defaultPrice: number | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { position, instrument, state } = row;
  const ccy = instrument.native_currency_code;
  const long = position.direction === "long";
  const closeWord = long ? "Sell" : "Buy to cover";

  const planned =
    level === "tp1" ? position.tp1_qty_pct : level === "tp2" ? position.tp2_qty_pct : null;
  const defaultQty =
    level === "stop"
      ? state.currentQty
      : Math.min(planned ?? state.currentQty, state.currentQty);

  const [qty, setQty] = useState(defaultQty > 0 ? String(defaultQty) : "");
  const [price, setPrice] = useState(defaultPrice != null ? String(defaultPrice) : "");
  const [date, setDate] = useState(todayStr());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function confirm() {
    setErr(null);
    const q = num(qty);
    const p = num(price);
    if (q == null || q <= 0) return setErr("Quantity must be greater than 0.");
    if (q > state.currentQty + 1e-9)
      return setErr(`You only hold ${fmtQty(state.currentQty)} unit(s).`);
    if (p == null || p <= 0) return setErr("Enter the fill price.");
    setBusy(true);
    try {
      await repo.logExit({
        positionId: position.id,
        portfolioId: position.portfolio_id,
        direction: position.direction,
        tradeCurrency: ccy,
        level,
        quantity: q,
        price: p,
        executedAt: new Date(`${date}T00:00:00.000Z`).toISOString(),
      });
      onDone();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  }

  return (
    <div className="scrim modal-scrim" onClick={onClose}>
      <div className="modal" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
        <h3>
          Log {LEVEL_LABEL[level]} {level === "stop" ? "exit" : "sale"} · {instrument.symbol}
        </h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 14, fontSize: 12.5 }}>
          {closeWord} from your {fmtQty(state.currentQty)}-unit position. Adjust to the actual fill.
        </p>

        <div className="grid2">
          <div className="field">
            <label>{closeWord} qty</label>
            <input autoFocus value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label>Fill price ({ccy})</label>
            <input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
          </div>
        </div>
        <div className="field">
          <label>Date</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>

        {err && <div className="err">{err}</div>}
        <div className="row-actions">
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={confirm} disabled={busy}>
            {busy ? "Logging…" : `Log ${closeWord.toLowerCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
}
