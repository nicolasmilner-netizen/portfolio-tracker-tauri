import { useState } from "react";
import * as repo from "../lib/repo";
import { MARKET_LIST, marketLabel, type Market } from "../lib/repo";
import type { Direction, TxSide } from "../lib/types";

const num = (s: string): number | null => {
  const v = parseFloat(s);
  return s.trim() === "" || !isFinite(v) ? null : v;
};
const todayStr = () => new Date().toISOString().slice(0, 10);

export function TradeForm({
  portfolioId,
  onClose,
  onDone,
}: {
  portfolioId: string;
  onClose: () => void;
  onDone: (positionId: string) => void;
}) {
  const [symbol, setSymbol] = useState("");
  const [market, setMarket] = useState<Market>("ASX");
  const [direction, setDirection] = useState<Direction>("long");
  const [side, setSide] = useState<TxSide>("buy");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [date, setDate] = useState(todayStr());
  const [stop, setStop] = useState("");
  const [tp1, setTp1] = useState("");
  const [tp1Qty, setTp1Qty] = useState("");
  const [tp2, setTp2] = useState("");
  const [tp2Qty, setTp2Qty] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function pickDirection(d: Direction) {
    setDirection(d);
    setSide(d === "long" ? "buy" : "sell"); // sensible opening side
  }

  async function submit() {
    setErr(null);
    const q = num(qty);
    const p = num(price);
    if (!symbol.trim()) return setErr("Enter a ticker symbol.");
    if (q == null || q <= 0) return setErr("Quantity must be greater than 0.");
    if (p == null || p <= 0) return setErr("Price must be greater than 0.");
    setBusy(true);
    try {
      const positionId = await repo.createTradeEntry({
        portfolioId,
        symbol,
        market,
        direction,
        side,
        quantity: q,
        price: p,
        fee: num(fee) ?? 0,
        executedAt: date ? new Date(`${date}T00:00:00.000Z`).toISOString() : undefined,
        stop: num(stop),
        tp1: num(tp1),
        tp1Pct: num(tp1Qty),
        tp2: num(tp2),
        tp2Pct: num(tp2Qty),
      });
      onDone(positionId);
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  }

  return (
    <div className="scrim modal-scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Add trade</h3>

        <div className="grid3">
          <div className="field">
            <label>Symbol</label>
            <input
              autoFocus
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder="DRO"
            />
          </div>
          <div className="field">
            <label>Market</label>
            <select value={market} onChange={(e) => setMarket(e.target.value as Market)}>
              {MARKET_LIST.map((m) => (
                <option key={m} value={m}>
                  {marketLabel(m)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Trade date</label>
            <input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>

        <div className="grid2">
          <div className="field">
            <label>Direction</label>
            <div className="seg">
              <button className={direction === "long" ? "on" : ""} onClick={() => pickDirection("long")}>
                Long
              </button>
              <button className={direction === "short" ? "on" : ""} onClick={() => pickDirection("short")}>
                Short
              </button>
            </div>
          </div>
          <div className="field">
            <label>Side</label>
            <div className="seg">
              <button className={side === "buy" ? "on" : ""} onClick={() => setSide("buy")}>
                Buy
              </button>
              <button className={side === "sell" ? "on" : ""} onClick={() => setSide("sell")}>
                Sell
              </button>
            </div>
          </div>
        </div>

        <div className="grid3">
          <div className="field">
            <label>Quantity</label>
            <input value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" inputMode="decimal" />
          </div>
          <div className="field">
            <label>Price</label>
            <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" inputMode="decimal" />
          </div>
          <div className="field">
            <label>Fee</label>
            <input value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0" inputMode="decimal" />
          </div>
        </div>

        <div className="grid3">
          <div className="field">
            <label>Stop-loss</label>
            <input value={stop} onChange={(e) => setStop(e.target.value)} placeholder="optional" inputMode="decimal" />
          </div>
          <div className="field">
            <label>TP1 price</label>
            <input value={tp1} onChange={(e) => setTp1(e.target.value)} placeholder="optional" inputMode="decimal" />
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
            <input value={tp2} onChange={(e) => setTp2(e.target.value)} placeholder="optional" inputMode="decimal" />
          </div>
          <div className="field">
            <label>TP2 sell qty</label>
            <input value={tp2Qty} onChange={(e) => setTp2Qty(e.target.value)} placeholder="units" inputMode="decimal" />
          </div>
        </div>

        {err && <div className="err">{err}</div>}

        <div className="row-actions">
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Add trade"}
          </button>
        </div>
      </div>
    </div>
  );
}
