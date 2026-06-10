// Display formatting helpers.

const AUD = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});
const AUD2 = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 2,
});

/** A$56,420 (no cents by default). */
export function fmtAud(n: number | null | undefined, cents = false): string {
  if (n == null || !isFinite(n)) return "—";
  return (cents ? AUD2 : AUD).format(n);
}

/** Signed AUD with explicit + / − (uses real minus glyph). */
export function fmtAudSigned(n: number | null | undefined, cents = false): string {
  if (n == null || !isFinite(n)) return "—";
  const s = fmtAud(Math.abs(n), cents);
  return n < 0 ? `−${s}` : `+${s}`;
}

/** +3.6% / −0.8% */
export function fmtPct(n: number | null | undefined, dp = 1): string {
  if (n == null || !isFinite(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${Math.abs(n).toFixed(dp)}%`;
}

/** Plain number with up to `dp` decimals, thousands separators. */
export function fmtNum(n: number | null | undefined, dp = 2): string {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString("en-AU", { maximumFractionDigits: dp });
}

/** Quantity — trims trailing zeros, up to 8 dp for crypto. */
export function fmtQty(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "—";
  return n.toLocaleString("en-AU", { maximumFractionDigits: 8 });
}

/** Native price with currency-aware decimals. */
export function fmtPrice(n: number | null | undefined, currency = "USD"): string {
  if (n == null || !isFinite(n)) return "—";
  const dp = currency === "JPY" ? 0 : n >= 1000 ? 0 : n >= 1 ? 2 : 4;
  return n.toLocaleString("en-AU", { maximumFractionDigits: dp });
}

export function classForPnl(n: number | null | undefined): "up" | "dn" | "flat" {
  if (n == null || n === 0) return "flat";
  return n > 0 ? "up" : "dn";
}
