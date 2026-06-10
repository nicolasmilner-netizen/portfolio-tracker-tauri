import { useEffect, useRef, useState } from "react";
import { createChart, CandlestickSeries, LineStyle, type UTCTimestamp } from "lightweight-charts";
import { invoke } from "@tauri-apps/api/core";

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function PriceChart({
  symbol,
  entry,
  stop,
  tp1,
  tp2,
}: {
  symbol: string;
  entry: number | null;
  stop: number | null;
  tp1: number | null;
  tp2: number | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "empty">("loading");

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let disposed = false;
    setStatus("loading");

    const chart = createChart(el, {
      width: el.clientWidth,
      height: 230,
      layout: {
        background: { color: "transparent" },
        textColor: "#8a7d6b",
        fontFamily: "ui-monospace, Menlo, monospace",
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "rgba(231,221,207,0.6)" },
        horzLines: { color: "rgba(231,221,207,0.6)" },
      },
      rightPriceScale: { borderColor: "#e7ddcf" },
      timeScale: { borderColor: "#e7ddcf", timeVisible: false },
      crosshair: { mode: 0 },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#15803d",
      downColor: "#b91c1c",
      borderVisible: false,
      wickUpColor: "#15803d",
      wickDownColor: "#b91c1c",
    });

    const ro = new ResizeObserver(() => {
      if (!disposed) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);

    invoke<Candle[]>("fetch_candles", { symbol, range: "6mo", interval: "1d" })
      .then((candles) => {
        if (disposed) return;
        if (!candles.length) {
          setStatus("empty");
          return;
        }
        series.setData(
          candles.map((c) => ({
            time: c.time as UTCTimestamp,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          })),
        );
        const line = (price: number | null, color: string, title: string) => {
          if (price == null) return;
          series.createPriceLine({
            price,
            color,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title,
          });
        };
        line(entry, "#ea580c", "entry");
        line(stop, "#b91c1c", "stop");
        line(tp1, "#15803d", "TP1");
        line(tp2, "#15803d", "TP2");
        chart.timeScale().fitContent();
        setStatus("ready");
      })
      .catch(() => {
        if (!disposed) setStatus("empty");
      });

    return () => {
      disposed = true;
      ro.disconnect();
      chart.remove();
    };
  }, [symbol, entry, stop, tp1, tp2]);

  return (
    <div style={{ position: "relative", margin: "12px 0" }}>
      <div ref={containerRef} style={{ width: "100%" }} />
      {status !== "ready" && (
        <div className="note-dim" style={{ position: "absolute", top: 8, left: 10 }}>
          {status === "loading" ? "loading chart…" : `no daily chart data for ${symbol}`}
        </div>
      )}
    </div>
  );
}
