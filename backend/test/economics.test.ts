import { test } from "node:test";
import assert from "node:assert/strict";
import { breakEvenCpaCents, effectiveDailyCap, marginCents, metaProfit, normalizeEconomics, orderCostCents } from "../../supabase/functions/_shared/core/economics.ts";
import { applyPolicyDefaults, checkTargeting, normalizePolicy } from "../../supabase/functions/_shared/core/targeting.ts";
import { validateAdDraft } from "../../supabase/functions/_shared/core/adValidation.ts";
import { OCS_SEASON, OCS_TARGETING_POLICY, OCS_UNIT_ECONOMICS } from "../../supabase/functions/_shared/core/copyKit.ts";

test("order cost matches the price tier at or below the amount", () => {
  assert.equal(orderCostCents(4990, OCS_UNIT_ECONOMICS), 800);
  assert.equal(orderCostCents(6990, OCS_UNIT_ECONOMICS), 3000);
  assert.equal(orderCostCents(7990, OCS_UNIT_ECONOMICS), 3000); // 3-minute movie plus an extra
  assert.equal(orderCostCents(1000, OCS_UNIT_ECONOMICS), 3000); // unknown: assume the most expensive
});

test("OCS break-even per sale is the smallest tier margin and matches the season preset", () => {
  assert.equal(marginCents(4990, OCS_UNIT_ECONOMICS), 4990 - 225 - 800);
  assert.equal(breakEvenCpaCents(OCS_UNIT_ECONOMICS), OCS_SEASON.break_even_cpa_cents);
  assert.ok(OCS_SEASON.suggested_target_cpa_cents < OCS_SEASON.break_even_cpa_cents);
  assert.equal(marginCents(5990, OCS_UNIT_ECONOMICS), 5990 - 264 - 1500);
  assert.ok(OCS_SEASON.no_sale_cutoff_cents <= OCS_SEASON.suggested_target_cpa_cents);
  assert.ok(OCS_SEASON.max_cpa_cents < OCS_SEASON.break_even_cpa_cents);
});

const pay = (amount: number, o: Partial<{ refunded_cents: number; meta_ad_id: string | null; status: string }> = {}) => ({
  amount_cents: amount, refunded_cents: 0, disputed_cents: 0, status: "paid", meta_ad_id: "ad1", meta_campaign_id: null, ...o,
});

test("Meta profit counts only Meta-attributed paid orders and subtracts fees, costs and spend", () => {
  const r = metaProfit([pay(4990), pay(6990), pay(5990, { meta_ad_id: null }), pay(4990, { status: "pending" })], 5000, OCS_UNIT_ECONOMICS);
  assert.equal(r.orders, 2);
  assert.equal(r.revenue_cents, 11980);
  assert.equal(r.profit_cents, 11980 - (225 + 303) - (800 + 3000) - 5000);
  const refunded = metaProfit([pay(4990, { refunded_cents: 4990, status: "refunded" })], 0, OCS_UNIT_ECONOMICS);
  assert.ok(refunded.profit_cents < 0);
});

test("boost cap applies only inside the window and only while profitable", () => {
  const s = { account_daily_budget_cap_cents: 10000, boost_daily_budget_cap_cents: 25000, boost_from: "2026-12-18", boost_to: "2026-12-23" };
  const profitable = metaProfit([pay(4990), pay(4990), pay(4990)], 6000, OCS_UNIT_ECONOMICS);
  const losing = metaProfit([pay(4990)], 6000, OCS_UNIT_ECONOMICS);
  assert.equal(effectiveDailyCap(s, "2026-12-15", profitable).cap_cents, 10000);
  assert.equal(effectiveDailyCap(s, "2026-12-19", profitable).cap_cents, 25000);
  assert.equal(effectiveDailyCap(s, "2026-12-19", losing).cap_cents, 10000);
  assert.equal(effectiveDailyCap(s, "2026-12-19", null).cap_cents, 10000);
  assert.equal(effectiveDailyCap(s, "2026-12-24", profitable).cap_cents, 10000);
});

test("economics input is validated", () => {
  assert.throws(() => normalizeEconomics({ tiers: [{ price_cents: "x", cost_cents: 1 }] }));
  assert.deepEqual(normalizeEconomics({ payment_fee_bps: 290 }), { payment_fee_bps: 290 });
});

test("targeting policy fills defaults and blocks countries and placements outside it", () => {
  const filled = applyPolicyDefaults({} as { countries?: string[]; age_min?: number; age_max?: number; placements?: "advantage_plus" | "facebook_instagram_feeds" }, OCS_TARGETING_POLICY);
  assert.deepEqual(filled.countries, ["US", "GB", "CA", "AU", "NZ", "IE"]);
  assert.equal(filled.age_min, 30);
  assert.equal(filled.placements, "facebook_instagram_feeds");
  assert.deepEqual(checkTargeting(filled, OCS_TARGETING_POLICY), []);
  const bad = checkTargeting({ countries: ["US", "IN"], placements: "advantage_plus", age_min: 18 }, OCS_TARGETING_POLICY);
  assert.deepEqual(bad.map((i) => i.code).sort(), ["age_below_default", "country_not_allowed", "placements_feeds_only"]);
  assert.deepEqual(checkTargeting({ countries: ["IN"], existing_adset_id: "123" }, OCS_TARGETING_POLICY), []);
});

test("draft validation rejects a country outside the site's list", () => {
  const issues = validateAdDraft(
    { name: "x", objective: "OUTCOME_SALES", daily_budget_cents: 5000, countries: ["IN"], age_min: 30, age_max: 65, placements: "facebook_instagram_feeds", end_time: "2026-12-25T08:00:00Z" },
    [], { ad_account_id: "act_1", pixel_id: "p", page_id: "pg", meta_status: "connected" },
    { now: new Date("2026-12-12T00:00:00Z"), policy: OCS_TARGETING_POLICY },
  );
  assert.ok(issues.some((i) => i.code === "country_not_allowed" && i.severity === "error"));
});

test("policy input is validated", () => {
  assert.throws(() => normalizePolicy({ allowed_countries: ["USA"] }));
  assert.throws(() => normalizePolicy({ allowed_countries: ["US"], default_countries: ["GB"] }));
  assert.deepEqual(normalizePolicy({ allowed_countries: ["us", "gb"] }), { allowed_countries: ["US", "GB"] });
});
