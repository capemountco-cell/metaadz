// Loads rows for a site + date range and runs the pure metrics functions.
import { buildHourlyBuckets, type HourlyInsightRow, type HourlyPaymentRow, type ObjectFilter } from "./core/hourly.ts";
import { dailySeries, type InsightRow, type PaymentRow, rollupByObject, summarize } from "./core/metrics.ts";
import { type Db, must, type Site } from "./db.ts";

export async function loadReportingRows(db: Db, site: Site, from: string, to: string) {
  const insights = must(
    await db.from("metaadz_insights_daily").select("date, campaign_id, adset_id, ad_id, spend_cents, impressions, clicks, link_clicks, meta_purchases, meta_purchase_value_cents, fetched_at")
      .eq("site_id", site.id).gte("date", from).lte("date", to).limit(50000),
    "loading insights",
  ) as InsightRow[];
  // deno-lint-ignore no-explicit-any
  const rawPayments = must(
    await db.from("metaadz_payments").select("id, kind, amount_cents, currency, paid_at, status, refunded_cents, disputed_cents, attribution_id, meta_ad_id, meta_campaign_id, visitor_attribution:metaadz_visitor_attribution(fbp, fbc)")
      .eq("site_id", site.id).gte("paid_at", `${from}T00:00:00Z`).lte("paid_at", `${to}T23:59:59.999Z`).limit(50000),
    "loading payments",
  ) as any[];
  const payments: PaymentRow[] = rawPayments.map((p) => ({
    ...p,
    has_meta_identifiers: !!(p.visitor_attribution && (p.visitor_attribution.fbp || p.visitor_attribution.fbc)),
  }));
  const adjustments = must(
    await db.from("metaadz_payment_adjustments").select("kind, amount_cents, currency, occurred_at")
      .eq("site_id", site.id).gte("occurred_at", `${from}T00:00:00Z`).lte("occurred_at", `${to}T23:59:59.999Z`),
    "loading adjustments",
  ) as Array<{ kind: "refund" | "dispute_opened" | "dispute_won" | "dispute_lost"; amount_cents: number; currency: string; occurred_at: string }>;
  const paymentIds = payments.map((p) => p.id);
  const metaEvents = paymentIds.length === 0 ? [] : must(
    await db.from("metaadz_meta_events").select("payment_id, status").in("payment_id", paymentIds.slice(0, 1000)),
    "loading CAPI status",
  ) as Array<{ payment_id: string | null; status: string }>;
  return { insights, payments, adjustments, metaEvents };
}

export async function buildSummary(db: Db, site: Site, from: string, to: string) {
  const rows = await loadReportingRows(db, site, from, to);
  const summary = summarize({ from, to, currency: site.currency, definition: site.conversion_definition, ...rows });
  const series = dailySeries({ from, to, currency: site.currency, definition: site.conversion_definition, insights: rows.insights, payments: rows.payments });
  return { summary, series, rows };
}

export async function adParentsMap(db: Db, siteId: string): Promise<Map<string, { adset_id: string | null; campaign_id: string | null }>> {
  const ads = must(await db.from("metaadz_meta_objects").select("meta_id, parent_meta_id, campaign_meta_id").eq("site_id", siteId).eq("level", "ad"), "loading ads") as Array<{ meta_id: string; parent_meta_id: string | null; campaign_meta_id: string | null }>;
  return new Map(ads.map((a) => [a.meta_id, { adset_id: a.parent_meta_id, campaign_id: a.campaign_meta_id }]));
}

export async function objectRollup(db: Db, site: Site, from: string, to: string) {
  const rows = await loadReportingRows(db, site, from, to);
  const parents = await adParentsMap(db, site.id);
  return rollupByObject({ from, to, currency: site.currency, definition: site.conversion_definition, insights: rows.insights, payments: rows.payments, adParents: parents });
}

/** 24 hourly buckets for one local date (site timezone), optionally for one campaign / ad set / ad. */
export async function buildHourly(db: Db, site: Site, date: string, filter: ObjectFilter | null) {
  const insights = must(
    await db.from("metaadz_insights_hourly").select("date, hour, campaign_id, adset_id, ad_id, spend_cents, impressions, clicks, fetched_at")
      .eq("site_id", site.id).eq("date", date).limit(50000),
    "loading hourly insights",
  ) as Array<HourlyInsightRow & { fetched_at: string }>;
  // Any timezone is within +/-14h of UTC, so [date-1 00:00Z, date+2 00:00Z) covers the whole local day.
  const day = 86_400_000;
  const base = Date.parse(`${date}T00:00:00Z`);
  const payments = must(
    await db.from("metaadz_payments").select("kind, amount_cents, currency, paid_at, status, meta_ad_id, meta_campaign_id")
      .eq("site_id", site.id).gte("paid_at", new Date(base - day).toISOString()).lt("paid_at", new Date(base + 2 * day).toISOString()).limit(50000),
    "loading payments",
  ) as HourlyPaymentRow[];
  const adParents = filter && filter.level !== "ad" ? await adParentsMap(db, site.id) : undefined;
  const { hours, totals } = buildHourlyBuckets({
    date, timeZone: site.timezone, currency: site.currency, definition: site.conversion_definition, insights, payments, filter, adParents,
  });
  let fetchedAt: string | null = null;
  for (const r of insights) if (!fetchedAt || r.fetched_at > fetchedAt) fetchedAt = r.fetched_at;
  return { date, timezone: site.timezone, currency: site.currency, filter, hours, totals, insights_fetched_at: fetchedAt };
}
