import Decimal from "decimal.js";

// Money and quantities travel as decimal strings and are only ever computed with Decimal:
// floating point would drift by a paisa and Tally rejects vouchers that don't balance.
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type DecimalLike = string | number | Decimal;

/** Parses "1,96,427.89", "(500.00)", "(-) 0.20", "Rs. 12.50", "-3". Returns null when it isn't a number. */
export function parseAmount(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim().replace(/[\u2212\u2013\u2014]/g, "-");
  if (!s) return null;
  s = s.replace(/^(rs\.?|inr|₹)\s*/i, "").replace(/\/-$/, "");
  let negative = false;
  if (/^\(-\)/.test(s)) { negative = true; s = s.slice(3); }
  else if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/^(rs\.?|inr|₹)\s*/i, "").replace(/[,\s]/g, "");
  if (/^-/.test(s)) { negative = !negative; s = s.slice(1); }
  else if (/-$/.test(s)) { negative = !negative; s = s.slice(0, -1); }
  else if (/^\+/.test(s)) s = s.slice(1);
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const d = new D(s);
  return (negative ? d.neg() : d).toFixed();
}

export const dec = (v: DecimalLike | null | undefined): Decimal => {
  if (v === null || v === undefined || v === "") return new D(0);
  try { return new D(v); } catch { return new D(0); }
};
export const isDecimal = (v: string): boolean => /^-?(\d+(\.\d+)?|\.\d+)$/.test(v);
/** Rounded to paise, as a fixed two-decimal string. */
export const money = (v: DecimalLike): string => {
  const s = new D(v).toDecimalPlaces(2).toFixed(2);
  return s === "-0.00" ? "0.00" : s;
};
export const sum = (values: DecimalLike[]): Decimal => values.reduce<Decimal>((a, b) => a.plus(dec(b)), new D(0));

/** 1196289 → "11,96,289.00" (Indian digit grouping). */
export function formatINR(v: DecimalLike, places = 2): string {
  const d = dec(v);
  const [int = "0", frac] = d.abs().toFixed(places).split(".");
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${d.isNeg() && !d.isZero() ? "-" : ""}${rest ? `${rest},` : ""}${last3}${frac ? `.${frac}` : ""}`;
}
export function formatQty(v: DecimalLike): string {
  const d = dec(v);
  return formatINR(d, Math.min(d.decimalPlaces(), 6));
}
