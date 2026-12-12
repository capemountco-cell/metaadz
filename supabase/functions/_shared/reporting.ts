// Loads rows for a site + date range and runs the pure metrics functions.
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
