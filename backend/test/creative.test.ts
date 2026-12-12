import { test } from "node:test";
import assert from "node:assert/strict";
import { hasBlockingIssues, lintCreative } from "../../supabase/functions/_shared/core/creativeLint.ts";
import { OCS_BRAND_PROFILE, OCS_SEED_CREATIVES, OCS_VIDEO_HOOKS } from "../../supabase/functions/_shared/core/copyKit.ts";
import { validateAdDraft } from "../../supabase/functions/_shared/core/adValidation.ts";

const base = {
  headline: "Your family, as a Christmas movie",
  primary_text: "Preview your characters free.",
  call_to_action: "LEARN_MORE",
  destination_url: "https://ourchristmasstory.org/",
};

test("every copy-kit seed creative is publishable (no blocking issues)", () => {
  for (const c of OCS_SEED_CREATIVES) {
    const issues = lintCreative(c, OCS_BRAND_PROFILE);
    assert.equal(hasBlockingIssues(issues), false, `${c.headline}: ${JSON.stringify(issues.filter((i) => i.severity === "error"))}`);
  }
});

test("all kit headlines are under 40 characters", () => {
  for (const h of OCS_BRAND_PROFILE.headlines ?? []) assert.ok([...h].length < 40, h);
});

test("'within 24 hours' is flagged as a risky claim with the safer wording", () => {
  const issues = lintCreative({ ...base, primary_text: "Ready within 24 hours." }, OCS_BRAND_PROFILE);
  const risky = issues.find((i) => i.code === "risky_claim");
  assert.ok(risky);
  assert.match(risky!.suggestion ?? "", /usually within a day/);
});

test("testimonial-like lines are blocked unless a real source is recorded", () => {
  const x = "Made an animated Christmas movie starring my family. Best gift idea I've had in years 🎄";
  assert.equal(hasBlockingIssues(lintCreative({ ...base, primary_text: x }, OCS_BRAND_PROFILE)), true);
  const hook = lintCreative({ ...base, primary_text: OCS_VIDEO_HOOKS[0] }, {});
  assert.ok(hook.some((i) => i.code === "testimonial_like"));
  const sourced = lintCreative({ ...base, primary_text: OCS_VIDEO_HOOKS[0], real_testimonial_source: "Review #123 by a customer" }, {});
  assert.ok(!sourced.some((i) => i.code === "testimonial_like"));
});

test("AI example people must be disclosed", () => {
  const bad = lintCreative({ ...base, primary_text: "Matt & Jess, ten Christmases in." }, OCS_BRAND_PROFILE);
  assert.ok(bad.some((i) => i.code === "ai_example_undisclosed"));
});

test("wrong price, wrong guarantee, link in bio, bad URL", () => {
  const issues = lintCreative(
    { ...base, primary_text: "Only $39.99 with a 30-day money-back guarantee. Link in bio", destination_url: "http://example.com" },
    OCS_BRAND_PROFILE,
  );
  const codes = issues.map((i) => i.code);
  for (const c of ["price_mismatch", "guarantee_mismatch", "link_in_bio", "url_not_https", "url_off_domain"]) assert.ok(codes.includes(c), c);
});

test("draft validation requires assets and clean creative", () => {
  const d = { name: "OCS - Gift", objective: "OUTCOME_SALES", daily_budget_cents: 3000, countries: ["US"], age_min: 25, age_max: 65, end_time: "2026-12-25T05:00:00Z" };
  const missing = validateAdDraft(d, [], {}, { now: new Date("2026-12-12T00:00:00Z") });
  assert.ok(missing.some((i) => i.code === "no_ad_account"));
  assert.ok(missing.some((i) => i.code === "no_pixel"));
  const ok = validateAdDraft(d, [], { ad_account_id: "act_1", page_id: "p", pixel_id: "px", meta_status: "connected" }, { now: new Date("2026-12-12T00:00:00Z") });
  assert.equal(ok.filter((i) => i.severity === "error").length, 0);
  const capped = validateAdDraft(d, [], { ad_account_id: "act_1", page_id: "p", pixel_id: "px" }, { maxDailyBudgetCents: 2000 });
  assert.ok(capped.some((i) => i.code === "budget_cap"));
});
