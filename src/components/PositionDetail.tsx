import { useState, type ReactNode } from "react";
import * as repo from "../lib/repo";
import { PriceChart } from "./PriceChart";
import { ConfirmSaleDialog } from "./ConfirmSaleDialog";
import type { EnrichedPosition } from "../lib/repo";
import type { Transaction } from "../lib/types";
import {
  fmtAud,
  fmtAudSigned,
  fmtPrice,
  fmtQty,
  fmtNum,
  classForPnl,
} from "../lib/format";

const num = (s: string): number | null => {
  const v = parseFloat(s);
  return s.trim() === "" || !isFinite(v) ? null : v;
};
const str = (n: number | null | undefined) => (n == null ? "" : String(n));

export function PositionDetail({
  row,
  onClose,
  onChanged,
}: {
  row: EnrichedPosition;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { position, instrument, state } = row;
  const ccy = instrument.native_currency_code;

  const [stop, setStop] = useState(str(position.stop_price));
  const [tp1, setTp1] = useState(str(position.tp1_price));
  const [tp1Qty, setTp1Qty] = useState(str(position.tp1_qty_pct));
  const [tp2, setTp2] = useState(str(position.tp2_price));
  const [tp2Qty, setTp2Qty] = useState(str(position.tp2_qty_pct));
  const [lastPx, setLastPx] = useState(str(row.lastPrice));
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [confirmSale, setConfirmSale] = useState<{ level: "tp1" | "tp2"; price: number } | null>(null);

  async function savePlan() {
    setBusy(true);
    await repo.updatePositionPlan(position.id, {
      stop: num(stop),
      tp1: num(tp1),
      tp1Pct: num(tp1Qty),
      tp2: num(tp2),
      tp2Pct: num(tp2Qty),
    });
    setBusy(false);
    onChanged();
  }

  async function saveLastPrice() {
    const p = num(lastPx);
    if (p == null) return;
    setBusy(true);
    await repo.setManualQuote(instrument.id, p);
    setBusy(false);
    onChanged();
  }

  async function removeTx(id: string) {
    setBusy(true);
    await repo.deleteTransaction(id, position.id, position.direction);
    setBusy(false);
    onChanged();
  }

  async function editTxDate(t: Transaction, dateStr: string) {
    if (!dateStr || dateStr === t.executed_at.slice(0, 10)) return;
    setBusy(true);
    await repo.updateTransactionDate(
      t.id,
      position.id,
      position.direction,
      new Date(`${dateStr}T00:00:00.000Z`).toISOString(),
    );
    setBusy(false);
    onChanged();
  }

  async function removePosition() {
    if (!confirmDel) {
      setConfirmDel(true);
      return;
    }
    setBusy(true);
    await repo.deletePosition(position.id);
    onChanged();
    onClose();
  }

  const stat = (k: string, v: ReactNode, cls = "") => (
    <div className="detail-stat">
      <span className="k">{k}</span>
      <span className={cls}>{v}</span>
    </div>
  );

  return (
    <div className="scrim" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
          <h3 style={{ margin: 0 }}>
            {instrument.symbol}{" "}
            <span className="note-dim">
              {instrument.name} · {position.direction} · {ccy}
            </span>
          </h3>
          <button className="btn ghost" onClick={onClose}>
            ✕
          </button>
        </div>

        <PriceChart
          symbol={instrument.yahoo_symbol ?? instrument.symbol}
          entry={state.avgEntry > 0 ? state.avgEntry : null}
          stop={position.stop_price}
          tp1={position.tp1_price}
          tp2={position.tp2_price}
        />

        {state.status === "closed" && <div className="banner-warn">Position is closed (quantity 0).</div>}

        {stat("Quantity", fmtQty(state.currentQty))}
        {stat("Avg entry", `${fmtPrice(state.avgEntry, ccy)} ${ccy}`)}
        {stat("Last price", row.lastPrice != null ? `${fmtPrice(row.lastPrice, ccy)} ${ccy}` : "—")}
        {stat("Market value", fmtAud(row.valueAud))}
        {stat("Unrealized", fmtAudSigned(row.unrealizedAud), classForPnl(row.unrealizedAud))}
        {stat("Realized", fmtNum(state.realizedPnl, 2) + ` ${ccy}`, classForPnl(state.realizedPnl))}
        {stat("R:R to TP1", row.rr1 != null ? fmtNum(row.rr1, 2) : "—")}

        <h3 style={{ marginTop: 20 }}>Set last price (manual)</h3>
        <div className="row" style={{ gap: 8 }}>
          <input
            className="field"
            style={{ flex: 1, padding: "8px 10px" }}
            value={lastPx}
            onChange={(e) => setLastPx(e.target.value)}
            placeholder={`price in ${ccy}`}
            inputMode="decimal"
          />
          <button className="btn" onClick={saveLastPrice} disabled={busy}>
            Set
          </button>
        </div>
        <p className="note-dim" style={{ marginTop: 6 }}>
          Live prices arrive in M3 — until then, set a price to position the rail.
        </p>

        <h3 style={{ marginTop: 20 }}>Stop / staged targets ({ccy})</h3>
        <div className="grid3">
          <div className="field">
            <label>Stop</label>
            <input value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label>TP1 price</label>
            <input value={tp1} onChange={(e) => setTp1(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label>TP1 sell qty</label>
            <input value={tp1Qty} onChange={(e) => setTp1Qty(e.target.value)} placeholder="units" inputMode="decimal" />
          </div>
        </div>
        <div className="grid3">
          <div className="field" aria-hidden />
          <div className="field">
            <label>TP2 price</label>
            <input value={tp2} onChange={(e) => setTp2(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label>TP2 sell qty</label>
            <input value={tp2Qty} onChange={(e) => setTp2Qty(e.target.value)} placeholder="units" inputMode="decimal" />
          </div>
        </div>
        <div className="row-actions" style={{ marginTop: 4 }}>
          <button className="btn primary" onClick={savePlan} disabled={busy}>
            Save plan
          </button>
        </div>

        {row.plan.milestones.length > 0 && (
          <div className="exit-plan">
            {row.plan.milestones.map((m) => {
              const sold = row.transactions
                .filter((t) => t.external_ref === m.label.toLowerCase())
                .reduce((s, t) => s + t.quantity, 0);
              return (
                <div className={`exit-row${m.actioned ? " sold" : m.hit ? " hit" : ""}`} key={m.label}>
                  <span className="el">
                    {m.label}{" "}
                    {m.actioned ? (
                      <span className="up">✓ sold {fmtQty(sold)}</span>
                    ) : m.hit ? (
                      <span className="up">✓ hit</span>
                    ) : row.plan.activeLabel === m.label ? (
                      <span className="note-dim">· next</span>
                    ) : (
                      <span className="note-dim">· pending</span>
                    )}
                  </span>
                  <span className="right">
                    <span className="er">
                      {fmtPrice(m.price, ccy)} {ccy}
                      {m.qty != null ? ` · ${fmtQty(m.qty)}u` : ""}
                    </span>
                    {m.hit && !m.actioned && state.currentQty > 0 && (
                      <button
                        className="btn micro primary"
                        onClick={() => setConfirmSale({ level: m.label.toLowerCase() as "tp1" | "tp2", price: m.price })}
                      >
                        Log sale
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
            {row.plan.allHit && <div className="note-dim" style={{ marginTop: 4 }}>All targets reached.</div>}
          </div>
        )}

        <h3 style={{ marginTop: 20 }}>
          Transactions ({row.transactions.length})
        </h3>
        {row.transactions.map((t) => (
          <div className="txline" key={t.id}>
            <span className={t.side === "buy" ? "side-buy" : "side-sell"}>{t.side.toUpperCase()}</span>
            <span>{fmtQty(t.quantity)} @ {fmtPrice(t.price, ccy)}</span>
            <input
              type="date"
              className="tx-date"
              value={t.executed_at.slice(0, 10)}
              max={new Date().toISOString().slice(0, 10)}
              disabled={busy}
              onChange={(e) => editTxDate(t, e.target.value)}
              title="Edit trade date"
            />
            <button className="btn ghost danger" onClick={() => removeTx(t.id)} disabled={busy}>
              ✕
            </button>
          </div>
        ))}
        <div className="note-dim" style={{ marginTop: 4 }}>Tip: edit a trade date to fix the performance history.</div>

        <div className="row-actions" style={{ marginTop: 20 }}>
          <button className="btn ghost danger" onClick={removePosition} disabled={busy}>
            {confirmDel ? "Click again to confirm" : "Delete position"}
          </button>
        </div>

        {confirmSale && (
          <ConfirmSaleDialog
            row={row}
            level={confirmSale.level}
            defaultPrice={confirmSale.price}
            onClose={() => setConfirmSale(null)}
            onDone={() => {
              setConfirmSale(null);
              onChanged();
            }}
          />
        )}
      </div>
    </div>
  );
}
