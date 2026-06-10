import type { EnrichedPosition } from "../lib/repo";
import type { Instrument } from "../lib/types";
import { fmtAud, fmtAudSigned, fmtPrice, fmtNum, fmtPct, classForPnl } from "../lib/format";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function marketBadge(i: Instrument): string {
  if (i.asset_class === "crypto") return "CRYPTO";
  switch (i.exchange_mic) {
    case "XASX": return "ASX";
    case "XHKG": return "HK";
    default: return "US";
  }
}

export function Rail({
  row,
  selected,
  onSelect,
}: {
  row: EnrichedPosition;
  selected: boolean;
  onSelect: () => void;
}) {
  const { position, instrument, state, rail, lastPrice, plan } = row;
  const ccy = instrument.native_currency_code;
  const long = position.direction === "long";
  const stop = position.stop_price;
  const final = position.tp2_price ?? position.tp1_price; // rail's far end (TP2 if set)
  const avg = state.avgEntry;
  const closed = position.status === "closed";

  // Normalize any price onto the stop(0)→final(1) rail.
  const normPos = (price: number | null | undefined): number | null =>
    stop != null && final != null && price != null && Math.abs(final - stop) > 1e-9
      ? long
        ? (price - stop) / (final - stop)
        : (stop - price) / (stop - final)
      : null;

  const m1 = plan.milestones.find((m) => m.label === "TP1");
  const m2 = plan.milestones.find((m) => m.label === "TP2");
  const entryP = normPos(avg);
  const tp1P = m2 ? normPos(m1?.price) : null; // intermediate node only when a further TP2 exists
  const finalHit = m2 ? !!m2.hit : !!m1?.hit;

  const full = rail.progress != null; // both stop and a target present
  const beadCls =
    rail.stopHit || rail.underwater ? "dn" : plan.allHit || rail.targetHit ? "up" : "";
  const beadLeft = full ? clamp01(rail.progress!) * 100 : 50;
  const pnlCls = classForPnl(row.unrealizedAud);

  // Progress toward the next unreached target (not the far end).
  const activeProg =
    plan.activeTarget != null && stop != null && lastPrice != null && Math.abs(plan.activeTarget - stop) > 1e-9
      ? long
        ? (lastPrice - stop) / (plan.activeTarget - stop)
        : (stop - lastPrice) / (stop - plan.activeTarget)
      : null;

  const rrFinal =
    avg > 0 && stop != null && final != null && Math.abs(avg - stop) > 1e-9
      ? Math.abs(final - avg) / Math.abs(avg - stop)
      : null;

  return (
    <div className={`rail-row${selected ? " sel" : ""}${closed ? " closed" : ""}`} onClick={onSelect}>
      <div className="sym">
        {instrument.symbol}
        {position.direction === "short" && <span className="mkt">SHORT</span>}
        <span className="mkt">{marketBadge(instrument)}</span>
      </div>

      <div className="endlbl">
        {stop != null ? fmtPrice(stop, ccy) : <span className="note-dim">—</span>}
        <span className="sub">stop</span>
      </div>

      <div className="railwrap">
        <div className={`track${full ? "" : " dashed"}`}>
          {full ? (
            <>
              <span className="node stop" />
              {entryP != null && (
                <span className="tick entry" style={{ left: `${clamp01(entryP) * 100}%` }} />
              )}
              {tp1P != null && (
                <span
                  className={`node mid${m1?.hit ? " hit" : ""}`}
                  style={{ left: `${clamp01(tp1P) * 100}%` }}
                  title={m1?.qty != null ? `TP1 · sell ${m1.qty}` : "TP1"}
                />
              )}
              <span className={`node target${finalHit ? " hit" : ""}`} />
              <span className={`bead ${beadCls}`} style={{ left: `${beadLeft}%` }} />
            </>
          ) : (
            lastPrice != null && <span className="bead" style={{ left: "50%" }} />
          )}
        </div>
        <div className="meta">
          <span>
            {lastPrice != null ? fmtPrice(lastPrice, ccy) : "—"}
            {row.dayChangePct != null && (
              <span className={classForPnl(row.dayChangePct)}> {fmtPct(row.dayChangePct)}</span>
            )}
            {row.lastPriceSource === "last-fill" ? " · last fill" : ""}
          </span>
          {closed ? (
            <span className="note-dim">closed{position.closed_at ? ` · ${position.closed_at.slice(0, 10)}` : ""}</span>
          ) : rail.stopHit ? (
            <span className="warn">⚠ at stop</span>
          ) : plan.allHit ? (
            <span className="up">targets hit ✓</span>
          ) : plan.activeLabel ? (
            <span>
              {m1?.hit && plan.activeLabel === "TP2" && <span className="up">TP1 ✓ · </span>}
              {activeProg != null
                ? `${Math.round(clamp01(activeProg) * 100)}% → ${plan.activeLabel}`
                : `→ ${plan.activeLabel}`}
            </span>
          ) : full ? (
            <span>{Math.round(clamp01(rail.progress!) * 100)}% → target</span>
          ) : (
            <span className="note-dim">set stop / target</span>
          )}
        </div>
      </div>

      <div className="endlbl r">
        {final != null ? fmtPrice(final, ccy) : <span className="note-dim">—</span>}
        <span className="sub">{rrFinal != null ? `R:R ${fmtNum(rrFinal, 1)}` : m2 ? "TP2" : "target"}</span>
      </div>

      <div className="cell-r">
        {closed ? (
          <>
            <div className="v sub-lbl">realized</div>
            <div className={`s ${classForPnl(row.realizedAud)}`}>{fmtAudSigned(row.realizedAud)}</div>
          </>
        ) : (
          <>
            <div className="v">{fmtAud(row.valueAud)}</div>
            <div className={`s ${pnlCls}`}>{fmtAudSigned(row.unrealizedAud)}</div>
          </>
        )}
      </div>
    </div>
  );
}
