// Unit economics and the profit-gated daily budget cap. Pure.
// Profit here = Meta-attributed Stripe money in, minus payment fees, cost of making each order
// and ad spend. It's what decides whether the budget may go above the normal cap.

export interface PriceTierCost {
  /** Price charged, in minor units (e.g. 4990). */
  price_cents: number;
  /** What one order at this price costs you to make (API costs etc.), in minor units. */
  cost_cents: number;
}

export interface UnitEconomics {
  tiers?: PriceTierCost[];
  /** Used when a payment matches no tier. Defaults to the most expensive tier's cost. */
  default_cost_cents?: number;
  /** Payment processor fee: basis points of the amount (290 = 2.9%) plus a fixed amount. */
  payment_fee_bps?: number;
  payment_fee_fixed_cents?: number;
}

export interface PaymentForProfit {
  amount_cents: number;
  refunded_cents: number;
  disputed_cents: number;
  status: string;
  meta_ad_id: string | null;
  meta_campaign_id: string | null;
}

const PAID = new Set(["succeeded", "paid", "partially_refunded", "refunded", "disputed"]);

export function normalizeEconomics(input: unknown): UnitEconomics {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw "unit_economics must be an object.";
  const i = input as Record<string, unknown>;
  const int = (v: unknown, key: string, max: number): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > max) throw `${key} must be a whole number from 0 to ${max}.`;
    return n;
  };
  const out: UnitEconomics = {};
  if (i.tiers !== undefined) {
    if (!Array.isArray(i.tiers) || i.tiers.length > 20) throw "tiers must be a list (at most 20).";
    out.tiers = i.tiers.map((t, n) => {
      const o = (t ?? {}) as Record<string, unknown>;
      return { price_cents: int(o.price_cents, `tiers[${n}].price_cents`, 100_000_000), cost_cents: int(o.cost_cents, `tiers[${n}].cost_cents`, 100_000_000) };
    });
  }
  if (i.default_cost_cents !== undefined) out.default_cost_cents = int(i.default_cost_cents, "default_cost_cents", 100_000_000);
  if (i.payment_fee_bps !== undefined) out.payment_fee_bps = int(i.payment_fee_bps, "payment_fee_bps", 2000);
  if (i.payment_fee_fixed_cents !== undefined) out.payment_fee_fixed_cents = int(i.payment_fee_fixed_cents, "payment_fee_fixed_cents", 10_000);
  return out;
}

export function hasEconomics(e: UnitEconomics | null | undefined): boolean {
  return !!e && ((e.tiers?.length ?? 0) > 0 || e.default_cost_cents !== undefined);
}

/** Cost of fulfilling an order of this amount. Matches the nearest tier at or below the amount
 *  (so an order with extras uses its base tier's cost), else the default/most expensive. */
export function orderCostCents(amountCents: number, e: UnitEconomics): number {
  const tiers = [...(e.tiers ?? [])].sort((a, b) => a.price_cents - b.price_cents);
  const fallback = e.default_cost_cents ?? (tiers.length ? Math.max(...tiers.map((t) => t.cost_cents)) : 0);
  let match: PriceTierCost | undefined;
  for (const t of tiers) if (t.price_cents <= amountCents) match = t;
  return match ? match.cost_cents : fallback;
}

export function paymentFeeCents(amountCents: number, e: UnitEconomics): number {
  return Math.round((amountCents * (e.payment_fee_bps ?? 0)) / 10_000) + (e.payment_fee_fixed_cents ?? 0);
}

/** What one order at this price leaves after fees and making it: the most you can pay per sale and break even. */
export function marginCents(priceCents: number, e: UnitEconomics): number {
  return priceCents - paymentFeeCents(priceCents, e) - orderCostCents(priceCents, e);
}

/** Break-even cost per sale, using the tier with the smallest margin (the safe number). */
export function breakEvenCpaCents(e: UnitEconomics): number | null {
  if (!e.tiers?.length) return null;
  return Math.min(...e.tiers.map((t) => marginCents(t.price_cents, e)));
}

export interface ProfitReport {
  orders: number;
  revenue_cents: number;
  fees_cents: number;
  cost_cents: number;
  spend_cents: number;
  profit_cents: number;
}

/** Profit from Meta-attributed orders over a window, after refunds, disputes, fees, order costs and ad spend. */
export function metaProfit(payments: PaymentForProfit[], spendCents: number, e: UnitEconomics): ProfitReport {
  let orders = 0, revenue = 0, fees = 0, cost = 0;
  for (const p of payments) {
    if (!PAID.has(p.status)) continue;
    if (!p.meta_ad_id && !p.meta_campaign_id) continue;
    orders++;
    revenue += p.amount_cents - (p.refunded_cents ?? 0) - (p.disputed_cents ?? 0);
    fees += paymentFeeCents(p.amount_cents, e);
    // A fully refunded order still cost money to make.
    cost += orderCostCents(p.amount_cents, e);
  }
  return { orders, revenue_cents: revenue, fees_cents: fees, cost_cents: cost, spend_cents: spendCents, profit_cents: revenue - fees - cost - spendCents };
}

export interface CapSettings {
  account_daily_budget_cap_cents: number | null;
  boost_daily_budget_cap_cents?: number | null;
  boost_from?: string | null; // YYYY-MM-DD inclusive
  boost_to?: string | null;
}

export interface EffectiveCap {
  cap_cents: number | null;
  boosted: boolean;
  reason: string;
}

/** Normal cap, or the boost cap inside the boost dates when recent Meta-attributed profit is above zero. */
export function effectiveDailyCap(s: CapSettings, todayIso: string, recentProfit: ProfitReport | null): EffectiveCap {
  const base = s.account_daily_budget_cap_cents;
  const boost = s.boost_daily_budget_cap_cents;
  if (!boost || !s.boost_from || !s.boost_to || (base !== null && boost <= base)) return { cap_cents: base, boosted: false, reason: "No boost configured." };
  if (todayIso < s.boost_from || todayIso > s.boost_to) return { cap_cents: base, boosted: false, reason: `Boost runs ${s.boost_from} to ${s.boost_to}.` };
  if (!recentProfit) return { cap_cents: base, boosted: false, reason: "Boost needs order costs set on the site to prove profit." };
  if (recentProfit.orders === 0 || recentProfit.profit_cents <= 0) {
    return { cap_cents: base, boosted: false, reason: `Boost window, but recent Meta profit is ${recentProfit.profit_cents} (minor units) on ${recentProfit.orders} orders. Holding the normal cap.` };
  }
  return { cap_cents: boost, boosted: true, reason: `Boost window and recent Meta profit is ${recentProfit.profit_cents} on ${recentProfit.orders} orders.` };
}
