import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkDateRange, fbcFromFbclid, normalizeAdAccountId, normalizeInsightsRow, parseMetaIdsFromUtm, pickPurchaseStat } from "../../supabase/functions/_shared/core/metaMapping.ts";
import { decryptSecret, encryptSecret } from "../../supabase/functions/_shared/core/crypto.ts";

test("purchase action picked once by priority (no double counting)", () => {
  const p = pickPurchaseStat([
    { action_type: "purchase", value: "3" },
    { action_type: "offsite_conversion.fb_pixel_purchase", value: "3" },
    { action_type: "omni_purchase", value: "3" },
  ]);
  assert.deepEqual(p, { type: "omni_purchase", value: 3 });
});

test("insights row normalization converts money to minor units", () => {
  const r = normalizeInsightsRow({
    date_start: "2026-12-10", ad_id: "123", adset_id: "45", campaign_id: "6", spend: "12.34", impressions: "1000", clicks: "20",
    account_currency: "USD",
    actions: [{ action_type: "link_click", value: "15" }, { action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }],
    action_values: [{ action_type: "offsite_conversion.fb_pixel_purchase", value: "99.80" }],
  });
  assert.equal(r.spend_cents, 1234);
  assert.equal(r.meta_purchases, 2);
  assert.equal(r.meta_purchase_value_cents, 9980);
  assert.equal(r.link_clicks, 15);
});

test("UTM ad id parsing only accepts numeric Meta ids", () => {
  assert.deepEqual(parseMetaIdsFromUtm({ utm_campaign: "120210000000000001", utm_term: "120210000000000002", utm_content: "120210000000000003" }), {
    campaignId: "120210000000000001", adsetId: "120210000000000002", adId: "120210000000000003",
  });
  assert.deepEqual(parseMetaIdsFromUtm({ utm_campaign: "xmas_gift", utm_content: "{{ad.id}}" }), { campaignId: undefined, adsetId: undefined, adId: undefined });
});

test("misc helpers", () => {
  assert.equal(fbcFromFbclid("abc", 1765000000000), "fb.1.1765000000000.abc");
  assert.equal(normalizeAdAccountId("123"), "act_123");
  assert.equal(normalizeAdAccountId("act_123"), "act_123");
  assert.deepEqual(chunkDateRange("2026-11-01", "2026-12-12", 30).length, 2);
});

test("token encryption round-trips and rejects wrong keys", async () => {
  const key = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");
  const ct = await encryptSecret("EAAB-secret-token", key);
  assert.notEqual(ct.includes("EAAB"), true);
  assert.equal(await decryptSecret(ct, key), "EAAB-secret-token");
  const other = Buffer.from(new Uint8Array(32).fill(8)).toString("base64");
  await assert.rejects(decryptSecret(ct, other));
});
