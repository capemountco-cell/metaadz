// Currency helpers. Stripe amounts are in the currency's minor unit.
// https://docs.stripe.com/currencies#zero-decimal
const ZERO_DECIMAL = new Set([
  "bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf",
]);
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

export function minorUnitDivisor(currency: string): number {
  const c = currency.toLowerCase();
  if (ZERO_DECIMAL.has(c)) return 1;
  if (THREE_DECIMAL.has(c)) return 1000;
  return 100;
}

export function minorToMajor(amountMinor: number, currency: string): number {
  const d = minorUnitDivisor(currency);
  return Math.round((amountMinor / d) * 1000) / 1000;
}

/** Parses a Meta decimal-string amount ("12.34") into minor units. */
export function majorStringToMinor(value: string | number | null | undefined, currency = "usd"): number {
  if (value === null || value === undefined || value === "") return 0;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * minorUnitDivisor(currency));
}
