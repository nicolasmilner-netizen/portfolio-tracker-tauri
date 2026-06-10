// Benchmark catalogue + daily-history fetch for the Stats tab. Series are fetched
// via the same Rust Yahoo `fetch_candles` command used by the price chart, so
// indices (^AXJO), futures (GC=F) and crypto (BTC-USD) all work.

import { invoke } from "@tauri-apps/api/core";

export interface Benchmark {
  key: string;
  label: string;
  symbol: string; // Yahoo symbol
  color: string;
  group: "index" | "metal" | "crypto";
}

export const BENCHMARKS: Benchmark[] = [
  { key: "asx", label: "ASX 200", symbol: "^AXJO", color: "#2563eb", group: "index" },
  { key: "nasdaq", label: "NASDAQ", symbol: "^IXIC", color: "#7c3aed", group: "index" },
  { key: "sp500", label: "S&P 500", symbol: "^GSPC", color: "#0891b2", group: "index" },
  { key: "dow", label: "Dow Jones", symbol: "^DJI", color: "#0d9488", group: "index" },
  { key: "hsi", label: "Hang Seng", symbol: "^HSI", color: "#db2777", group: "index" },
  { key: "gold", label: "Gold", symbol: "GC=F", color: "#a16207", group: "metal" },
  { key: "silver", label: "Silver", symbol: "SI=F", color: "#94a3b8", group: "metal" },
  { key: "btc", label: "Bitcoin", symbol: "BTC-USD", color: "#f59e0b", group: "crypto" },
];

interface Candle {
  time: number; // unix seconds
  close: number;
}

export interface DatedClose {
  date: string; // YYYY-MM-DD
  close: number;
}

/** Yahoo range string that comfortably covers a start date. */
export function rangeFor(startDate: string | null): string {
  if (!startDate) return "1y";
  const start = new Date(`${startDate}T00:00:00Z`).getTime();
  const days = (Date.now() - start) / 86_400_000;
  if (days <= 33) return "1mo";
  if (days <= 95) return "3mo";
  if (days <= 185) return "6mo";
  if (days <= 370) return "1y";
  if (days <= 740) return "2y";
  if (days <= 1850) return "5y";
  return "max";
}

/** Daily closes for a Yahoo symbol as {date, close}. Empty array on failure. */
export async function fetchDailyCloses(symbol: string, range: string): Promise<DatedClose[]> {
  try {
    const candles = await invoke<Candle[]>("fetch_candles", { symbol, range, interval: "1d" });
    return candles.map((c) => ({ date: new Date(c.time * 1000).toISOString().slice(0, 10), close: c.close }));
  } catch {
    return [];
  }
}

/** A {date->close} map (used by the TWR reconstruction). */
export function toCloseMap(closes: DatedClose[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const c of closes) m[c.date] = c.close;
  return m;
}
