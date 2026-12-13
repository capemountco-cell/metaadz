import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateRules, resolveStatus, type Context, type ObjectState, type Rule } from "../../supabase/functions/_shared/core/automation.ts";

const now = new Date("2026-12-12T12:00:00Z");
const ctx = (o: Partial<Context> = {}): Context => ({
  now, ownerMode: "auto", killSwitch: false, insightsFetchedAt: new Date("2026-12-12T11:00:00Z"), staleInsightsHours: 6,
  recentActions: [], openActionObjectIds: new Set(), actionsToday: 0, maxActionsPerDay: 10, accountDailyCapCents: null,
  currentAccountDailyBudgetCents: 0, seasonEndDate: "2026-12-25", attributionCoverage: 0.9, ...o,
});
const rule = (o: Partial<Rule>): Rule => ({
  id: "r1", name: "rule", kind: "pause_no_purchases", scope_level: "ad", scope_meta_ids: [], enabled: true, conditions: {},
  target_cpa_cents: 2500, budget_cap_cents: null, cooldown_hours: 24, require_approval: false, dry_run: false, ...o,
});
const ad = (o: Partial<ObjectState>): ObjectState => ({
  meta_id: "a1", level: "ad", name: "Ad 1", status: "ACTIVE", daily_budget_cents: null, spend_cents: 6000, stripe_purchases: 0,
  stripe_revenue_cents: 0, meta_purchases: 0, first_delivery_date: "2026-12-08", days_with_delivery: 5, ...o,
});

test("pauses an ad with 3+ days, spend >= 2x target CPA and zero first-party purchases", () => {
  const e = evaluateRules([rule({})], [ad({})], ctx());
  assert.equal(e.actions.length, 1);
  assert.equal(e.actions[0].action, "pause");
  assert.equal(e.actions[0].status, "approved");
});

test("does not pause young or low-spend ads, or ads with purchases", () => {
  assert.equal(evaluateRules([rule({})], [ad({ first_delivery_date: "2026-12-11" })], ctx()).actions.length, 0);
  assert.equal(evaluateRules([rule({})], [ad({ spend_cents: 4000 })], ctx()).actions.length, 0);
  assert.equal(evaluateRules([rule({})], [ad({ stripe_purchases: 1 })], ctx()).actions.length, 0);
});

test("kill switch and stale insights block everything", () => {
  assert.equal(evaluateRules([rule({})], [ad({})], ctx({ killSwitch: true })).blocked !== null, true);
  const stale = evaluateRules([rule({})], [ad({})], ctx({ insightsFetchedAt: new Date("2026-12-12T01:00:00Z") }));
  assert.equal(stale.actions.length, 0);
  assert.match(stale.skipped[0].reason, /old/);
});

test("low attribution coverage downgrades a pause to a recommendation", () => {
  const e = evaluateRules([rule({})], [ad({})], ctx({ attributionCoverage: 0.2 }));
  assert.equal(e.actions[0].status, "recommended");
});

test("mode resolution: dry run > approval > auto", () => {
  assert.equal(resolveStatus(rule({ dry_run: true }), "auto"), "recommended");
  assert.equal(resolveStatus(rule({}), "dry_run"), "recommended");
  assert.equal(resolveStatus(rule({ require_approval: true }), "auto"), "pending_approval");
  assert.equal(resolveStatus(rule({}), "approval"), "pending_approval");
  assert.equal(resolveStatus(rule({}), "auto"), "approved");
});

test("scale winner raises budget gradually and respects caps + season end", () => {
  const scale = rule({ id: "r2", kind: "scale_winner", scope_level: "adset", budget_cap_cents: 5000 });
  const adset = ad({ meta_id: "s1", level: "adset", daily_budget_cents: 3000, spend_cents: 6000, stripe_purchases: 4 });
  const e = evaluateRules([scale], [adset], ctx());
  assert.equal(e.actions.length, 1);
  assert.deepEqual(e.actions[0].after_value, { daily_budget_cents: 3600 });
  const capped = evaluateRules([scale], [{ ...adset, daily_budget_cents: 5000 }], ctx());
  assert.equal(capped.actions.length, 0);
  const late = evaluateRules([scale], [adset], ctx({ now: new Date("2026-12-24T12:00:00Z"), insightsFetchedAt: new Date("2026-12-24T11:00:00Z") }));
  assert.equal(late.actions.length, 0);
  // Near the account cap, the raise is trimmed to the room left; with under 1.00 of room it's skipped.
  const acct = evaluateRules([scale], [adset], ctx({ accountDailyCapCents: 3300, currentAccountDailyBudgetCents: 3000 }));
  assert.equal(acct.actions.length, 1);
  assert.deepEqual(acct.actions[0].after_value, { daily_budget_cents: 3300 });
  const full = evaluateRules([scale], [adset], ctx({ accountDailyCapCents: 3050, currentAccountDailyBudgetCents: 3000 }));
  assert.equal(full.actions.length, 0);
});

test("scale winner only adds budget where yesterday's budget was nearly all spent", () => {
  const scale = rule({ id: "r2", kind: "scale_winner", scope_level: "adset", budget_cap_cents: 25000, conditions: { min_purchases: 2, window_days: 1, increase_pct: 25, min_budget_utilization: 0.9 } });
  const adset = ad({ meta_id: "s1", level: "adset", daily_budget_cents: 5000, spend_cents: 4000, stripe_purchases: 2, first_delivery_date: "2026-12-11" });
  const underSpent = evaluateRules([scale], [{ ...adset, last_day_spend_cents: 3000 }], ctx());
  assert.equal(underSpent.actions.length, 0);
  assert.match(underSpent.skipped[0].reason, /wouldn't be used/);
  const fullySpent = evaluateRules([scale], [{ ...adset, last_day_spend_cents: 4800 }], ctx());
  assert.equal(fullySpent.actions.length, 1);
  assert.deepEqual(fullySpent.actions[0].after_value, { daily_budget_cents: 6250 });
});

test("fast kill: pauses an ad on its first day once it spends break-even with no sale", () => {
  const kill = rule({ conditions: { min_days: 0, min_spend_cents: 3687, min_spend_multiple_of_target_cpa: 0 } });
  const fresh = ad({ first_delivery_date: "2026-12-12", days_with_delivery: 1 });
  assert.equal(evaluateRules([kill], [{ ...fresh, spend_cents: 3000 }], ctx()).actions.length, 0);
  const e = evaluateRules([kill], [{ ...fresh, spend_cents: 3700 }], ctx());
  assert.equal(e.actions.length, 1);
  assert.equal(e.actions[0].action, "pause");
  assert.equal(evaluateRules([kill], [{ ...fresh, spend_cents: 3700, stripe_purchases: 1 }], ctx()).actions.length, 0);
});

test("scale rule without a budget cap is not ready", () => {
  const e = evaluateRules([rule({ kind: "scale_winner", scope_level: "adset" })], [], ctx());
  assert.match(e.skipped[0].reason, /budget cap/);
});

test("conflicts, cooldowns, duplicate locks and daily limits", () => {
  const scale = rule({ id: "r2", kind: "scale_winner", scope_level: "adset", budget_cap_cents: 9000 });
  const pause = rule({ id: "r3", kind: "pause_high_cpa", scope_level: "adset", target_cpa_cents: 1000 });
  const adset = ad({ meta_id: "s1", level: "adset", daily_budget_cents: 3000, spend_cents: 40000, stripe_purchases: 4 });
  // CPA 10000 > 2.5x1000 => pause; scale needs CPA <= 2500 (r2 target) => not triggered. Force both via target on r2.
  const both = evaluateRules([{ ...scale, target_cpa_cents: 20000 }, pause], [adset], ctx());
  assert.equal(both.actions.length, 1);
  assert.equal(both.actions[0].action, "pause");
  const cooled = evaluateRules([pause], [adset], ctx({ recentActions: [{ object_meta_id: "s1", created_at: "2026-12-12T06:00:00Z", status: "executed" }] }));
  assert.equal(cooled.actions.length, 0);
  const locked = evaluateRules([pause], [adset], ctx({ openActionObjectIds: new Set(["s1"]) }));
  assert.equal(locked.actions.length, 0);
  const limited = evaluateRules([pause], [adset], ctx({ actionsToday: 10 }));
  assert.equal(limited.actions.length, 0);
});

test("season end pause fires after the end date only", () => {
  const r = rule({ id: "r4", kind: "season_end_pause", scope_level: "campaign" });
  const camp = ad({ meta_id: "c1", level: "campaign" });
  assert.equal(evaluateRules([r], [camp], ctx()).actions.length, 0);
  const after = evaluateRules([r], [camp], ctx({ now: new Date("2026-12-25T01:00:00Z"), insightsFetchedAt: null }));
  assert.equal(after.actions.length, 1);
});
