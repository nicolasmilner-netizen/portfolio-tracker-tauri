import { useEffect, useRef } from "react";
import { createChart, LineSeries, LineStyle, type Time } from "lightweight-charts";

export interface PerfSeries {
  key: string;
  label: string;
  color: string;
  width?: number;
  points: { date: string; value: number }[];
}

/** Overlays several rebased-to-100 return lines (portfolio + benchmarks). */
export function PerformanceChart({ series, height = 300 }: { series: PerfSeries[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let disposed = false;

    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { color: "transparent" },
        textColor: "#8a7d6b",
        fontFamily: "ui-monospace, Menlo, monospace",
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "rgba(231,221,207,0.5)" },
        horzLines: { color: "rgba(231,221,207,0.5)" },
      },
      rightPriceScale: { borderColor: "#e7ddcf" },
      timeScale: { borderColor: "#e7ddcf", timeVisible: false },
      crosshair: { mode: 1 },
    });

    const ro = new ResizeObserver(() => {
      if (!disposed) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);

    let first = true;
    for (const s of series) {
      if (s.points.length === 0) continue;
      const ls = chart.addSeries(LineSeries, {
        color: s.color,
        lineWidth: (s.width ?? 2) as 1 | 2 | 3 | 4,
        priceLineVisible: false,
        lastValueVisible: true,
        title: s.label,
      });
      ls.setData(s.points.map((p) => ({ time: p.date as Time, value: p.value })));
      if (first) {
        ls.createPriceLine({
          price: 100,
          color: "#d8ccb8",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: "start",
        });
        first = false;
      }
    }
    chart.timeScale().fitContent();

    return () => {
      disposed = true;
      ro.disconnect();
      chart.remove();
    };
  }, [series, height]);

  return <div ref={ref} style={{ width: "100%" }} />;
}
