import { useEffect, useRef, useState, type ReactNode } from "react";
import * as repo from "../lib/repo";
import type { PortfolioStats, PerfInputs } from "../lib/repo";
import type { FxMap } from "../lib/fx";
import { fmtAud, fmtAudSigned, fmtNum, classForPnl } from "../lib/format";
import { BENCHMARKS, rangeFor, fetchDailyCloses, toCloseMap, type DatedClose } from "../lib/benchmarks";
import {
  buildTwrIndex,
  clipFrom,
  totalReturnPct,
  type PerfPoint,
} from "../lib/portfolio/performance";
import { PerformanceChart, type PerfSeries } from "./PerformanceChart";

const YOU_COLOR = "#ea580c";
const pct = (n: number | null | undefined) =>
  n == null ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;

export function StatsView({
  portfolioId,
  portfolioName,
  fx,
}: {
  portfolioId: string;
  portfolioName: string;
  fx: FxMap;
}) {
  const [data, setData] = useState<{ stats: PortfolioStats; perf: PerfInputs } | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set(["asx", "nasdaq", "gold"]));
  const [portfolioSeries, setPortfolioSeries] = useState<PerfPoint[] | null>(null);
  const [benchSeries, setBenchSeries] = useState<Record<string, PerfPoint[]>>({});
  const [perfLoading, setPerfLoading] = useState(true);
  const [perfNote, setPerfNote] = useState<string | null>(null);
  const benchCache = useRef<Record<string, DatedClose[]>>({});
  // Read FX without making it a dep — otherwise the 90s price poll (new fx object)
  // would re-fetch all candle history. The view remounts each time it's opened, so
  // it always loads fresh with current data anyway.
  const fxRef = useRef(fx);
  fxRef.current = fx;

  // Load summary stats + the inputs the performance curve needs.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPortfolioSeries(null);
    setBenchSeries({});
    benchCache.current = {};
    (async () => {
      try {
        const res = await repo.loadPortfolioStats(portfolioId, fxRef.current);
        if (!cancelled) setData(res);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [portfolioId]);

  // Reconstruct the portfolio's time-weighted return curve from holding history.
  useEffect(() => {
    if (!data) return;
    const { perf } = data;
    let cancelled = false;
    setPerfLoading(true);
    setPerfNote(null);
    (async () => {
      const range = rangeFor(perf.firstTradeDate);
      const withSym = perf.instruments.filter((i) => i.yahooSymbol);
      const closes: Record<string, Record<string, number>> = {};
      let missing = 0;
      await Promise.all(
        withSym.map(async (i) => {
          const c = await fetchDailyCloses(i.yahooSymbol!, range);
          if (c.length) closes[i.id] = toCloseMap(c);
          else missing++;
        }),
      );
      if (cancelled) return;
      setPortfolioSeries(buildTwrIndex({ txs: perf.txs, closes, fxToAud: perf.fxToAud }));
      setPerfNote(missing > 0 ? `Price history unavailable for ${missing} holding(s); the portfolio line is approximate.` : null);
      setPerfLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [data]);

  // Fetch the selected benchmarks (cached) and rebase to the portfolio's start.
  useEffect(() => {
    if (!data) return;
    const start = data.perf.firstTradeDate;
    const range = rangeFor(start);
    let cancelled = false;
    (async () => {
      const next: Record<string, PerfPoint[]> = {};
      await Promise.all(
        [...selected].map(async (key) => {
          const b = BENCHMARKS.find((x) => x.key === key);
          if (!b) return;
          if (!benchCache.current[b.symbol]) benchCache.current[b.symbol] = await fetchDailyCloses(b.symbol, range);
          next[key] = clipFrom(benchCache.current[b.symbol].map((c) => ({ date: c.date, value: c.close })), start);
        }),
      );
      if (!cancelled) setBenchSeries(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [data, selected]);

  function toggle(key: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  if (loading || !data) {
    return <div className="empty">Loading statistics…</div>;
  }
  const { stats } = data;
  if (stats.openCount + stats.closedCount === 0) {
    return (
      <div className="empty">
        <b>No positions yet.</b>
        <p className="muted">Add trades to this portfolio to see statistics.</p>
      </div>
    );
  }

  const chartSeries: PerfSeries[] = [
    ...(portfolioSeries && portfolioSeries.length
      ? [{ key: "you", label: "You", color: YOU_COLOR, width: 3, points: portfolioSeries }]
      : []),
    ...[...selected].map((key) => {
      const b = BENCHMARKS.find((x) => x.key === key)!;
      return { key, label: b.label, color: b.color, width: 2, points: benchSeries[key] ?? [] };
    }),
  ];

  const bars = [
    ...(portfolioSeries && portfolioSeries.length
      ? [{ key: "you", label: "You", color: YOU_COLOR, ret: totalReturnPct(portfolioSeries) }]
      : []),
    ...[...selected].map((key) => {
      const b = BENCHMARKS.find((x) => x.key === key)!;
      return { key, label: b.label, color: b.color, ret: totalReturnPct(benchSeries[key] ?? []) };
    }),
  ]
    .filter((x) => x.ret != null)
    .sort((a, b) => (b.ret as number) - (a.ret as number));
  const maxAbs = Math.max(1, ...bars.map((b) => Math.abs(b.ret as number)));

  const stat = (label: string, value: ReactNode, cls = "") => (
    <div className="stat-card">
      <div className="l">{label}</div>
      <div className={`v ${cls}`}>{value}</div>
    </div>
  );

  return (
    <div className="stats">
      <div className="note-dim" style={{ marginBottom: 10 }}>
        {portfolioName} · {stats.openCount} open · {stats.closedCount} closed
      </div>

      {/* Summary */}
      <div className="stat-grid">
        {stat("Market value", fmtAud(stats.marketValueAud))}
        {stat("Total P&L", fmtAudSigned(stats.totalPnlAud), classForPnl(stats.totalPnlAud))}
        {stat("Return (on cost)", pct(stats.returnPct), classForPnl(stats.returnPct))}
        {stat("Realized P&L", fmtAudSigned(stats.realizedAud), classForPnl(stats.realizedAud))}
        {stat("Unrealized", fmtAudSigned(stats.unrealizedAud), classForPnl(stats.unrealizedAud))}
        {stat("Realized value", fmtAud(stats.realizedProceedsAud))}
        {stat("Invested", fmtAud(stats.investedAud))}
        {stat("Day P&L", fmtAudSigned(stats.dayPnlAud), classForPnl(stats.dayPnlAud))}
        {stat("Fees paid", fmtAud(stats.feesAud))}
        {stat("Open risk → stops", fmtAud(stats.riskAud), "risk")}
      </div>

      {/* Performance vs benchmarks */}
      <div className="stat-section">
        <div className="stat-h">
          Performance vs benchmarks
          {data.perf.firstTradeDate && (
            <span className="note-dim"> · since {data.perf.firstTradeDate} · time-weighted, rebased to 100</span>
          )}
        </div>
        <div className="bench-toggles">
          {BENCHMARKS.map((b) => (
            <button
              key={b.key}
              className={`pill${selected.has(b.key) ? " on" : ""}`}
              onClick={() => toggle(b.key)}
            >
              <span className="dot" style={{ background: b.color }} />
              {b.label}
            </button>
          ))}
        </div>

        {perfLoading ? (
          <div className="chart-ph">reconstructing your performance…</div>
        ) : chartSeries.some((s) => s.points.length) ? (
          <PerformanceChart series={chartSeries} />
        ) : (
          <div className="chart-ph">Couldn't load price history for this comparison.</div>
        )}
        {perfNote && <div className="note-dim" style={{ marginTop: 4 }}>{perfNote}</div>}

        {/* Comparison bars */}
        <div className="bench-bars">
          {bars.map((b) => {
            const r = b.ret as number;
            return (
              <div className={`bench-bar${b.key === "you" ? " you" : ""}`} key={b.key}>
                <span className="bl">{b.label}</span>
                <span className="track">
                  <span
                    className={`fill ${r >= 0 ? "up" : "dn"}`}
                    style={{ width: `${(Math.abs(r) / maxAbs) * 100}%`, background: b.color }}
                  />
                </span>
                <span className={`br ${classForPnl(r)}`}>{pct(r)}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Allocation + position stats */}
      <div className="stat-cols">
        <div className="stat-section">
          <div className="stat-h">Allocation by market</div>
          {stats.byMarket.length === 0 ? (
            <div className="note-dim">No open positions.</div>
          ) : (
            stats.byMarket.map((m) => (
              <div className="alloc-row" key={m.market}>
                <span className="al">{m.market}</span>
                <span className="track">
                  <span className="fill accent" style={{ width: `${m.pct}%` }} />
                </span>
                <span className="ar">
                  {fmtAud(m.valueAud)} <span className="note-dim">{m.pct.toFixed(0)}%</span>
                </span>
              </div>
            ))
          )}
          <div className="stat-h" style={{ marginTop: 16 }}>Top positions</div>
          {stats.topPositions.length === 0 ? (
            <div className="note-dim">No open positions.</div>
          ) : (
            stats.topPositions.map((p) => (
              <div className="alloc-row" key={p.symbol}>
                <span className="al">{p.symbol}</span>
                <span className="track">
                  <span className="fill accent" style={{ width: `${p.pct}%` }} />
                </span>
                <span className="ar">
                  {fmtAud(p.valueAud)} <span className="note-dim">{p.pct.toFixed(0)}%</span>
                </span>
              </div>
            ))
          )}
        </div>

        <div className="stat-section">
          <div className="stat-h">Position stats</div>
          <div className="detail-stat"><span className="k">Open / closed</span><span>{stats.openCount} / {stats.closedCount}</span></div>
          <div className="detail-stat"><span className="k">Win rate (closed)</span><span>{stats.winRate == null ? "—" : `${stats.winRate.toFixed(0)}%`}</span></div>
          <div className="detail-stat">
            <span className="k">Best position</span>
            <span className={stats.best ? classForPnl(stats.best.pnlAud) : ""}>
              {stats.best ? `${stats.best.symbol} ${fmtAudSigned(stats.best.pnlAud)}` : "—"}
            </span>
          </div>
          <div className="detail-stat">
            <span className="k">Worst position</span>
            <span className={stats.worst ? classForPnl(stats.worst.pnlAud) : ""}>
              {stats.worst ? `${stats.worst.symbol} ${fmtAudSigned(stats.worst.pnlAud)}` : "—"}
            </span>
          </div>
          <div className="detail-stat"><span className="k">Avg R:R (open)</span><span>{stats.avgRr == null ? "—" : fmtNum(stats.avgRr, 2)}</span></div>
          <div className="detail-stat"><span className="k">Total invested</span><span>{fmtAud(stats.investedAud)}</span></div>
          <div className="detail-stat"><span className="k">Realized value</span><span>{fmtAud(stats.realizedProceedsAud)}</span></div>
        </div>
      </div>
    </div>
  );
}
