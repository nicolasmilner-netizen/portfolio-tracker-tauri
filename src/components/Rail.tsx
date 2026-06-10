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
  const { position, instrument, state, rail, lastPrice, rr1 } = row;
  const ccy = instrument.native_currency_code;
  const long = position.direction === "long";
  const stop = position.stop_price;
  const target = position.tp1_price;
  const avg = state.avgEntry;

  // Entry's normalized position along the stop→target rail.
  let entryP: number | null = null;
  if (stop != null && target != null && Math.abs(target - stop) > 1e-9) {
    entryP = long ? (avg - stop) / (target - stop) : (stop - avg) / (stop - target);
  }

  const full = rail.progress != null; // both stop and target present
  const beadCls =
    rail.stopHit || rail.underwater
      ? "dn"
      : rail.targetHit || (rail.progress != null && rail.progress >= 1)
        ? "up"
        : "";
  const beadLeft = full ? clamp01(rail.progress!) * 100 : 50;
  const pnlCls = classForPnl(row.unrealizedAud);

  return (
    <div className={`rail-row${selected ? " sel" : ""}`} onClick={onSelect}>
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
              <span className={`node target${rail.targetHit ? " hit" : ""}`} />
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
          {rail.stopHit ? (
            <span className="warn">⚠ at stop</span>
          ) : rail.targetHit ? (
            <span className="up">target hit ✓</span>
          ) : full ? (
            <span>{Math.round(clamp01(rail.progress!) * 100)}% → target</span>
          ) : (
            <span className="note-dim">set stop / target</span>
          )}
        </div>
      </div>

      <div className="endlbl r">
        {target != null ? fmtPrice(target, ccy) : <span className="note-dim">—</span>}
        <span className="sub">{rr1 != null ? `R:R ${fmtNum(rr1, 1)}` : "target"}</span>
      </div>

      <div className="cell-r">
        <div className="v">{fmtAud(row.valueAud)}</div>
        <div className={`s ${pnlCls}`}>{fmtAudSigned(row.unrealizedAud)}</div>
      </div>
    </div>
  );
}
