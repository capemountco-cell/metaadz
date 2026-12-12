import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildHourlyBuckets,
  type HourlyInsightRow,
  type HourlyPaymentRow,
  insightMatchesFilter,
  liveSalesTotals,
  localDate,
  localDateHour,
  paymentMatchesFilter,
  startOfLocalDayUtc,
  toLiveSales,
} from "../../supabase/functions/_shared/core/hourly.ts";
import { HOURLY_BREAKDOWN, normalizeHourlyInsightsRow, parseHourBucket } from "../../supabase/functions/_shared/core/metaMapping.ts";

const NY = "America/New_York";

test("hour bucket parsing", () => {
  assert.equal(parseHourBucket("13:00:00 - 13:59:59"), 13);
  assert.equal(parseHourBucket("00:00:00 - 00:59:59"), 0);
  assert.equal(parseHourBucket("23:00:00 - 23:59:59"), 23);
  assert.equal(parseHourBucket("7:00:00 - 7:59:59"), 7);
  assert.equal(parseHourBucket("24:00:00 - 24:59:59"), null);
  assert.equal(parseHourBucket("13:00:00 - 14:59:59"), null);
  assert.equal(parseHourBucket("garbage"), null);
  assert.equal(parseHourBucket(undefined), null);
  assert.equal(parseHourBucket(13), null);
});

test("hourly insights row normalization", () => {
  const n = normalizeHourlyInsightsRow({
    date_start: "2026-12-12", ad_id: "123", adset_id: "45", campaign_id: "6", spend: "1.23", impressions: "100", clicks: "4",
    account_currency: "USD", actions: [{ action_type: "link_click", value: "3" }, { action_type: "omni_purchase", value: "1" }],
    [HOURLY_BREAKDOWN]: "09:00:00 - 09:59:59",
  });
  assert.deepEqual(n, {
    date: "2026-12-12", hour: 9, campaign_id: "6", adset_id: "45", ad_id: "123", spend_cents: 123, impressions: 100, clicks: 4, link_clicks: 3, meta_purchases: 1,
  });
  assert.equal(normalizeHourlyInsightsRow({ date_start: "2026-12-12", ad_id: "1", [HOURLY_BREAKDOWN]: "bad" }), null);
  assert.equal(normalizeHourlyInsightsRow({ date_start: "2026-12-12", [HOURLY_BREAKDOWN]: "01:00:00 - 01:59:59" }), null);
});

test("local date/hour in the site timezone", () => {
  // 03:30 UTC on Dec 13 is 22:30 on Dec 12 in New York (UTC-5).
  assert.deepEqual(localDateHour("2026-12-13T03:30:00Z", NY), { date: "2026-12-12", hour: 22 });
  assert.deepEqual(localDateHour("2026-12-12T05:00:00Z", NY), { date: "2026-12-12", hour: 0 });
  assert.deepEqual(localDateHour("2026-12-12T04:59:59Z", NY), { date: "2026-12-11", hour: 23 });
  assert.deepEqual(localDateHour("2026-12-12T00:00:00Z", "UTC"), { date: "2026-12-12", hour: 0 });
  assert.equal(localDateHour("nope", NY), null);
  assert.equal(localDate(new Date("2026-12-13T03:30:00Z"), NY), "2026-12-12");
  assert.equal(localDate(new Date("2026-12-13T03:30:00Z"), NY, -1), "2026-12-11");
  assert.equal(localDate(new Date("2026-03-01T03:30:00Z"), NY, -1), "2026-02-27");
});

test("start of local day in UTC, including DST days", () => {
  assert.equal(startOfLocalDayUtc("2026-12-12", NY).toISOString(), "2026-12-12T05:00:00.000Z");
  assert.equal(startOfLocalDayUtc("2026-07-04", NY).toISOString(), "2026-07-04T04:00:00.000Z");
  // DST starts 2026-03-08 at 02:00 local; midnight is still EST.
  assert.equal(startOfLocalDayUtc("2026-03-08", NY).toISOString(), "2026-03-08T05:00:00.000Z");
  assert.equal(startOfLocalDayUtc("2026-11-01", NY).toISOString(), "2026-11-01T04:00:00.000Z");
  assert.equal(startOfLocalDayUtc("2026-12-12", "UTC").toISOString(), "2026-12-12T00:00:00.000Z");
  assert.equal(startOfLocalDayUtc("2026-12-12", "Pacific/Auckland").toISOString(), "2026-12-11T11:00:00.000Z");
});

const insights: HourlyInsightRow[] = [
  { date: "2026-12-12", hour: 9, campaign_id: "c1", adset_id: "s1", ad_id: "a1", spend_cents: 500, impressions: 100, clicks: 3 },
  { date: "2026-12-12", hour: 9, campaign_id: "c1", adset_id: "s2", ad_id: "a2", spend_cents: 200, impressions: 50, clicks: 1 },
  { date: "2026-12-12", hour: 22, campaign_id: "c2", adset_id: "s3", ad_id: "a3", spend_cents: 100, impressions: 10, clicks: 0 },
  { date: "2026-12-11", hour: 9, campaign_id: "c1", adset_id: "s1", ad_id: "a1", spend_cents: 9999, impressions: 1, clicks: 1 },
];
const pay = (p: Partial<HourlyPaymentRow>): HourlyPaymentRow => ({
  kind: "one_time", amount_cents: 5990, currency: "usd", paid_at: null, status: "paid", meta_ad_id: null, meta_campaign_id: null, ...p,
});
const payments: HourlyPaymentRow[] = [
  pay({ paid_at: "2026-12-12T14:10:00Z", meta_ad_id: "a1", meta_campaign_id: "c1" }), // 09:10 NY
  pay({ paid_at: "2026-12-13T03:30:00Z", meta_ad_id: "a3" }), // 22:30 NY on Dec 12 (UTC date is Dec 13)
  pay({ paid_at: "2026-12-12T04:30:00Z" }), // 23:30 NY on Dec 11 -> excluded
  pay({ paid_at: "2026-12-12T15:00:00Z", currency: "eur" }), // other currency -> excluded
  pay({ paid_at: "2026-12-12T15:00:00Z", status: "pending" }), // pending -> excluded
  pay({ paid_at: "2026-12-12T16:00:00Z", kind: "subscription_renewal", amount_cents: 999 }), // revenue only
  pay({ paid_at: null }),
];

test("hourly buckets: 24 hours, timezone edges, totals", () => {
  const { hours, totals } = buildHourlyBuckets({ date: "2026-12-12", timeZone: NY, currency: "USD", definition: "one_time_purchase", insights, payments });
  assert.equal(hours.length, 24);
  assert.deepEqual(hours.map((h) => h.hour), Array.from({ length: 24 }, (_, i) => i));
  assert.deepEqual(hours[9], { hour: 9, spend_cents: 700, impressions: 150, clicks: 4, stripe_purchases: 1, stripe_revenue_cents: 5990 });
  assert.deepEqual(hours[22], { hour: 22, spend_cents: 100, impressions: 10, clicks: 0, stripe_purchases: 1, stripe_revenue_cents: 5990 });
  assert.deepEqual(hours[11], { hour: 11, spend_cents: 0, impressions: 0, clicks: 0, stripe_purchases: 0, stripe_revenue_cents: 999 });
  assert.equal(hours[23].stripe_purchases, 0);
  assert.deepEqual(totals, { spend_cents: 800, impressions: 160, clicks: 4, stripe_purchases: 2, stripe_revenue_cents: 5990 * 2 + 999 });
});

test("hourly buckets in UTC put the late sale on the next day", () => {
  const { totals } = buildHourlyBuckets({ date: "2026-12-12", timeZone: "UTC", currency: "usd", definition: "one_time_purchase", insights: [], payments });
  // 14:10Z, 04:30Z one_time + 16:00Z renewal; 03:30Z on Dec 13 is excluded.
  assert.equal(totals.stripe_purchases, 2);
});

const parents = new Map([
  ["a1", { adset_id: "s1", campaign_id: "c1" }],
  ["a2", { adset_id: "s2", campaign_id: "c1" }],
  ["a3", { adset_id: "s3", campaign_id: "c2" }],
]);

test("hourly buckets filtered to an ad / ad set / campaign", () => {
  const ad = buildHourlyBuckets({ date: "2026-12-12", timeZone: NY, currency: "usd", definition: "one_time_purchase", insights, payments, filter: { level: "ad", meta_id: "a1" } });
  assert.deepEqual(ad.totals, { spend_cents: 500, impressions: 100, clicks: 3, stripe_purchases: 1, stripe_revenue_cents: 5990 });
  const adset = buildHourlyBuckets({ date: "2026-12-12", timeZone: NY, currency: "usd", definition: "one_time_purchase", insights, payments, filter: { level: "adset", meta_id: "s3" }, adParents: parents });
  assert.deepEqual(adset.totals, { spend_cents: 100, impressions: 10, clicks: 0, stripe_purchases: 1, stripe_revenue_cents: 5990 });
  assert.equal(adset.hours[22].stripe_purchases, 1);
  const camp = buildHourlyBuckets({ date: "2026-12-12", timeZone: NY, currency: "usd", definition: "one_time_purchase", insights, payments, filter: { level: "campaign", meta_id: "c1" }, adParents: parents });
  assert.deepEqual(camp.totals, { spend_cents: 700, impressions: 150, clicks: 4, stripe_purchases: 1, stripe_revenue_cents: 5990 });
});

test("filter matching rules", () => {
  assert.equal(paymentMatchesFilter({ meta_ad_id: null, meta_campaign_id: "c9" }, { level: "campaign", meta_id: "c9" }, parents), true);
  assert.equal(paymentMatchesFilter({ meta_ad_id: "a2", meta_campaign_id: null }, { level: "campaign", meta_id: "c1" }, parents), true);
  assert.equal(paymentMatchesFilter({ meta_ad_id: "unknown", meta_campaign_id: null }, { level: "adset", meta_id: "s1" }, parents), false);
  assert.equal(paymentMatchesFilter({ meta_ad_id: null, meta_campaign_id: null }, { level: "ad", meta_id: "a1" }), false);
  assert.equal(paymentMatchesFilter({ meta_ad_id: null, meta_campaign_id: null }, null), true);
  assert.equal(insightMatchesFilter({ ad_id: "a1", adset_id: "s1", campaign_id: "c1" }, { level: "adset", meta_id: "s1" }), true);
  assert.equal(insightMatchesFilter({ ad_id: "a1", adset_id: "s1", campaign_id: "c1" }, { level: "campaign", meta_id: "c2" }), false);
});

test("live sales never leak personal fields and resolve names", () => {
  const rows = [
    { id: "p1", paid_at: "2026-12-12T15:00:00Z", amount_cents: 5990, currency: "USD", kind: "one_time", status: "paid", meta_ad_id: "a1", meta_campaign_id: null, customer_email_sha256: "abc", stripe_customer_id: "cus_1", email: "x@example.com" },
    { id: "p2", paid_at: "2026-12-12T14:00:00Z", amount_cents: 2990, currency: "usd", kind: "one_time", status: "pending", meta_ad_id: null, meta_campaign_id: null },
    { id: "p3", paid_at: "2026-12-12T13:00:00Z", amount_cents: 1000, currency: "eur", kind: "one_time", status: "paid", meta_ad_id: null, meta_campaign_id: "c2" },
  ];
  const names = new Map<string, string | null>([["a1", "Gift ad"], ["c1", "Christmas"], ["c2", "Europe"]]);
  const sales = toLiveSales(rows, names, new Map([["a1", "c1"]]));
  assert.deepEqual(Object.keys(sales[0]).sort(), ["ad_name", "amount_cents", "attributed", "campaign_name", "currency", "id", "kind", "paid_at", "status"]);
  assert.deepEqual(sales[0], { id: "p1", paid_at: "2026-12-12T15:00:00Z", amount_cents: 5990, currency: "usd", kind: "one_time", status: "paid", ad_name: "Gift ad", campaign_name: "Christmas", attributed: true });
  assert.equal(sales[1].attributed, false);
  assert.equal(sales[1].ad_name, null);
  assert.equal(sales[2].campaign_name, "Europe");
  assert.equal(JSON.stringify(sales).includes("example.com"), false);
  assert.equal(JSON.stringify(sales).includes("cus_"), false);
  assert.deepEqual(liveSalesTotals(sales, "USD"), { count: 1, revenue_cents: 5990 });
});
