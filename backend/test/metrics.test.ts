import { test } from "node:test";
import assert from "node:assert/strict";
import { cpa, dailySeries, roas, rollupByObject, summarize, type InsightRow, type PaymentRow } from "../../supabase/functions/_shared/core/metrics.ts";

const insights: InsightRow[] = [
  { date: "2026-12-10", campaign_id: "c1", adset_id: "s1", ad_id: "a1", spend_cents: 3000, impressions: 1000, clicks: 40, meta_purchases: 2, meta_purchase_value_cents: 9980, fetched_at: "2026-12-12T10:00:00Z" },
  { date: "2026-12-11", campaign_id: "c1", adset_id: "s1", ad_id: "a2", spend_cents: 2000, impressions: 800, clicks: 10, meta_purchases: 0, meta_purchase_value_cents: 0, fetched_at: "2026-12-12T11:00:00Z" },
  { date: "2026-11-30", campaign_id: "c1", adset_id: "s1", ad_id: "a1", spend_cents: 9999, impressions: 1, clicks: 1, meta_purchases: 9, meta_purchase_value_cents: 1, fetched_at: "2026-12-01T00:00:00Z" },
];
const payments: PaymentRow[] = [
  { id: "p1", kind: "one_time", amount_cents: 4990, currency: "usd", paid_at: "2026-12-10T20:00:00Z", status: "paid", refunded_cents: 0, disputed_cents: 0, attribution_id: "att1", meta_ad_id: "a1", meta_campaign_id: "c1", has_meta_identifiers: true },
  { id: "p2", kind: "one_time", amount_cents: 6990, currency: "usd", paid_at: "2026-12-11T09:00:00Z", status: "refunded", refunded_cents: 6990, disputed_cents: 0, attribution_id: null, meta_ad_id: null, meta_campaign_id: null },
  { id: "p3", kind: "subscription_renewal", amount_cents: 999, currency: "usd", paid_at: "2026-12-11T09:00:00Z", status: "paid", refunded_cents: 0, disputed_cents: 0, attribution_id: null, meta_ad_id: null, meta_campaign_id: null },
  { id: "p4", kind: "one_time", amount_cents: 4990, currency: "eur", paid_at: "2026-12-11T09:00:00Z", status: "paid", refunded_cents: 0, disputed_cents: 0, attribution_id: null, meta_ad_id: null, meta_campaign_id: null },
];

test("CPA/ROAS never divide by zero", () => {
  assert.deepEqual(cpa(5000, 0), { value: null, label: "No purchases" });
  assert.deepEqual(roas(5000, 0), { value: null, label: "No spend" });
  assert.deepEqual(cpa(5000, 2), { value: 2500, label: null });
  assert.deepEqual(roas(10000, 5000), { value: 2, label: null });
});

test("summary keeps Stripe and Meta views separate", () => {
  const s = summarize({
    from: "2026-12-10", to: "2026-12-12", currency: "USD", definition: "one_time_purchase",
    insights, payments,
    adjustments: [{ kind: "refund", amount_cents: 6990, currency: "usd", occurred_at: "2026-12-12T08:00:00Z" }],
    metaEvents: [{ payment_id: "p1", status: "sent" }, { payment_id: "p2", status: "failed" }],
  });
  assert.equal(s.spend_cents, 5000);
  assert.equal(s.meta.purchases, 2);
  assert.equal(s.meta.purchase_value_cents, 9980);
  assert.equal(s.stripe.purchases, 2);
  assert.equal(s.stripe.renewals, 1);
  assert.equal(s.stripe.gross_cents, 4990 + 6990 + 999);
  assert.equal(s.stripe.refunds_cents, 6990);
  assert.equal(s.stripe.net_cents, 4990 + 999);
  assert.equal(s.stripe.excluded_other_currency, 1);
  assert.deepEqual(s.stripe.cpa_cents, { value: 2500, label: null });
  assert.equal(s.attribution_coverage.eligible, 2);
  assert.equal(s.attribution_coverage.capi_delivered, 1);
  assert.equal(s.attribution_coverage.ratio, 0.5);
  assert.equal(s.freshness.insights_fetched_at, "2026-12-12T11:00:00Z");
});

test("rollup joins first-party purchases to ad, ad set and campaign", () => {
  const m = rollupByObject({
    from: "2026-12-10", to: "2026-12-12", currency: "usd", definition: "one_time_purchase", insights, payments,
    adParents: new Map([["a1", { adset_id: "s1", campaign_id: "c1" }]]),
  });
  assert.equal(m.get("a1")?.stripe_purchases, 1);
  assert.equal(m.get("s1")?.stripe_purchases, 1);
  assert.equal(m.get("c1")?.stripe_purchases, 1);
  assert.equal(m.get("a2")?.stripe_purchases, 0);
  assert.equal(m.get("a2")?.stripe_cpa_cents.label, "No purchases");
  assert.equal(m.get("c1")?.spend_cents, 5000);
  assert.equal(m.get("c1")?.days_with_delivery, 2);
});

test("daily series covers every day in range", () => {
  const d = dailySeries({ from: "2026-12-10", to: "2026-12-12", currency: "usd", definition: "one_time_purchase", insights, payments });
  assert.equal(d.length, 3);
  assert.equal(d[0].stripe_purchases, 1);
  assert.equal(d[2].spend_cents, 0);
});
