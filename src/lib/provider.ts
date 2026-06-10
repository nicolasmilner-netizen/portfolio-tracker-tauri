// Market-data provider (M3 = Yahoo quotes + frankfurter.dev FX via Rust commands).
// Swappable: a keyed provider (EODHD) can replace the Rust command later behind
// this same interface.

import { invoke } from "@tauri-apps/api/core";
import { execute, select } from "./db";

interface QuoteOut {
  symbol: string;
  price: number | null;
  prev_close: number | null;
  currency: string | null;
  ok: boolean;
}
interface FxOut {
  base: string;
  rate: number | null;
  date: string | null;
  ok: boolean;
}

export interface RefreshResult {
  quotes: number;
  fx: number;
  at: string;
  failed: string[];
}

/** Fetch live quotes + FX for a portfolio's open positions and cache them. */
export async function refreshMarketData(portfolioId: string): Promise<RefreshResult> {
  const instruments = await select<{
    id: string;
    yahoo_symbol: string | null;
    native_currency_code: string;
  }>(
    `SELECT DISTINCT i.id, i.yahoo_symbol, i.native_currency_code
     FROM instruments i
     JOIN positions p ON p.instrument_id = i.id
     WHERE p.portfolio_id = ? AND p.status = 'open'`,
    [portfolioId],
  );

  const symbolToId = new Map<string, string>();
  const symbols: string[] = [];
  const currencies = new Set<string>();
  for (const r of instruments) {
    currencies.add(r.native_currency_code);
    if (r.yahoo_symbol) {
      symbols.push(r.yahoo_symbol);
      symbolToId.set(r.yahoo_symbol, r.id);
    }
  }

  const at = new Date().toISOString();
  const failed: string[] = [];
  let quoteCount = 0;
  let fxCount = 0;

  if (symbols.length) {
    const quotes = await invoke<QuoteOut[]>("fetch_quotes", { symbols });
    for (const q of quotes) {
      const id = symbolToId.get(q.symbol);
      if (!q.ok || q.price == null || !id) {
        failed.push(q.symbol);
        continue;
      }
      const changePct =
        q.prev_close && q.prev_close !== 0 ? ((q.price - q.prev_close) / q.prev_close) * 100 : 0;
      await execute(
        `INSERT INTO quotes (instrument_id, price, change_pct, prev_close, as_of, source)
         VALUES (?, ?, ?, ?, ?, 'yahoo')
         ON CONFLICT(instrument_id) DO UPDATE SET
           price = excluded.price, change_pct = excluded.change_pct,
           prev_close = excluded.prev_close, as_of = excluded.as_of, source = 'yahoo'`,
        [id, q.price, changePct, q.prev_close ?? null, at],
      );
      quoteCount++;
    }
  }

  const bases = [...currencies].filter((c) => c !== "AUD");
  if (bases.length) {
    const fx = await invoke<FxOut[]>("fetch_fx", { bases });
    for (const f of fx) {
      if (!f.ok || f.rate == null) {
        failed.push(`FX ${f.base}`);
        continue;
      }
      const date = f.date ?? at.slice(0, 10);
      await execute(
        `INSERT INTO fx_rates (base_code, quote_code, rate, rate_date, source)
         VALUES (?, 'AUD', ?, ?, 'frankfurter')
         ON CONFLICT(base_code, quote_code, rate_date) DO UPDATE SET rate = excluded.rate, source = 'frankfurter'`,
        [f.base, f.rate, date],
      );
      fxCount++;
    }
  }

  return { quotes: quoteCount, fx: fxCount, at, failed };
}
