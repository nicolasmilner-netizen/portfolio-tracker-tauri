// FX → AUD. In M2 this reads any rates already in `fx_rates` and otherwise falls
// back to rough constants so AUD totals render before live FX exists. M3 keeps
// this same interface but populates `fx_rates` from frankfurter.dev.

import { select } from "./db";

export type FxMap = Record<string, number>; // currency code -> units of AUD per 1 unit

// Rough fallbacks (1 foreign unit -> AUD), only used when no rate is stored.
const FALLBACK: FxMap = {
  AUD: 1,
  USD: 1.52,
  HKD: 0.195,
  EUR: 1.64,
  GBP: 1.92,
  JPY: 0.0099,
  CNY: 0.21,
  SGD: 1.13,
};

/**
 * Load a currency→AUD map. Uses the latest stored rate per base currency where
 * quote = 'AUD', falling back to constants for anything missing.
 */
export async function loadFxMap(): Promise<FxMap> {
  const map: FxMap = { ...FALLBACK };
  try {
    const rows = await select<{ base_code: string; rate: number }>(
      `SELECT base_code, rate FROM fx_rates
       WHERE quote_code = 'AUD'
       AND rate_date = (
         SELECT MAX(rate_date) FROM fx_rates f2
         WHERE f2.base_code = fx_rates.base_code AND f2.quote_code = 'AUD'
       )`,
    );
    for (const r of rows) map[r.base_code] = r.rate;
  } catch {
    // table may be empty; fallbacks are fine.
  }
  map.AUD = 1;
  return map;
}

export function toAud(
  amount: number | null | undefined,
  currency: string,
  fx: FxMap,
): number | null {
  if (amount == null || !isFinite(amount)) return null;
  const rate = fx[currency] ?? FALLBACK[currency] ?? 1;
  return amount * rate;
}
