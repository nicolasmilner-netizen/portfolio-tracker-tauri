// Pure symbol helpers (no DB / Tauri deps), so they're unit-testable.

// Crypto CSVs often carry pair/product tickers (COINBASE:BTCUSD, BTC-USD,
// ETHUSDT) rather than the bare coin Yahoo wants (BTC -> BTC-USD).
const CRYPTO_QUOTES = ["USDT", "USDC", "USDD", "USD", "AUD", "EUR", "GBP", "DAI"];

/** Reduce a crypto pair/product symbol to its base coin (e.g. "COINBASE:BTCUSD"
 *  -> "BTC", "ETH-USD" -> "ETH", "SOLUSDT" -> "SOL"). */
export function normalizeCryptoSymbol(raw: string): string {
  let s = raw.toUpperCase().trim();
  const colon = s.lastIndexOf(":");
  if (colon >= 0) s = s.slice(colon + 1); // drop an exchange prefix
  s = s.replace(/[/\-_ ]/g, ""); // drop separators
  for (const q of CRYPTO_QUOTES) {
    if (s.length > q.length && s.endsWith(q)) {
      s = s.slice(0, -q.length);
      break;
    }
  }
  return s || raw.toUpperCase().trim();
}
