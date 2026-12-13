// Hourly view + live sales feed. Pure: no I/O, so it is unit-tested from backend/test.
//
// Timezones: Meta's hourly breakdown ("hourly_stats_aggregated_by_advertiser_time_zone") is bucketed
// in the AD ACCOUNT's timezone. Stripe payments are bucketed here in the SITE's timezone. We assume the
// two are the same (set the site timezone to match the ad account in Settings); if they differ, spend
// and sales will be shifted against each other by the offset between the two zones.
import { isAcquisitionKind, type ConversionDefinition, type PaymentKind } from "./types.ts";

export interface HourlyInsightRow {
  date: string; // YYYY-MM-DD in the ad account timezone
  hour: number; // 0-23
  campaign_id: string | null;
  adset_id: string | null;
  ad_id: string;
  spend_cents: number;
  impressions: number;
  clicks: number;
}

export interface HourlyPaymentRow {
  kind: PaymentKind;
  amount_cents: number;
  currency: string;
  paid_at: string | null;
  status?: string;
  meta_ad_id: string | null;
  meta_campaign_id: string | null;
}

export type ObjectLevel = "ad" | "adset" | "campaign";

export interface ObjectFilter {
  level: ObjectLevel;
  meta_id: string;
}

export type AdParents = Map<string, { adset_id: string | null; campaign_id: string | null }>;

export interface HourBucket {
  hour: number;
  spend_cents: number;
  impressions: number;
  clicks: number;
  stripe_purchases: number;
  stripe_revenue_cents: number;
}

export type HourlyTotals = Omit<HourBucket, "hour">;

const partsCache = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = partsCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partsCache.set(timeZone, f);
  }
  return f;
}

/** True if the IANA timezone name is usable. */
export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClock(ms: number, timeZone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    // Some engines render midnight as "24" even with h23; normalise.
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar date + hour of an instant in the given timezone. */
export function localDateHour(isoTs: string, timeZone: string): { date: string; hour: number } | null {
  const ms = Date.parse(isoTs);
  if (!Number.isFinite(ms)) return null;
  const w = wallClock(ms, timeZone);
  return { date: `${w.year}-${pad(w.month)}-${pad(w.day)}`, hour: w.hour };
}

/** Today's date (YYYY-MM-DD) in the timezone; offsetDays shifts it (e.g. -1 for yesterday). */
export function localDate(now: Date, timeZone: string, offsetDays = 0): string {
  const w = wallClock(now.getTime(), timeZone);
  const d = new Date(Date.UTC(w.year, w.month - 1, w.day + offsetDays));
  return d.toISOString().slice(0, 10);
}

/** Offset (ms) of the timezone from UTC at the given instant: local wall clock minus UTC. */
function offsetMs(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant of local midnight at the start of `date` in the timezone (DST-safe). */
export function startOfLocalDayUtc(date: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  let t = guess - offsetMs(guess, timeZone);
  // Re-check with the offset that applies at the candidate instant (handles DST changes near midnight).
  const t2 = guess - offsetMs(t, timeZone);
  if (t2 !== t) t = t2;
  return new Date(t);
}

/** Does a payment belong to the selected campaign / ad set / ad? Same join as rollupByObject. */
export function paymentMatchesFilter(p: Pick<HourlyPaymentRow, "meta_ad_id" | "meta_campaign_id">, filter: ObjectFilter | null | undefined, adParents?: AdParents): boolean {
  if (!filter) return true;
  const parents = p.meta_ad_id ? adParents?.get(p.meta_ad_id) : undefined;
  switch (filter.level) {
    case "ad":
      return p.meta_ad_id === filter.meta_id;
    case "adset":
      return !!parents && parents.adset_id === filter.meta_id;
    case "campaign":
      return (parents?.campaign_id ?? p.meta_campaign_id) === filter.meta_id;
  }
}

export function insightMatchesFilter(r: Pick<HourlyInsightRow, "ad_id" | "adset_id" | "campaign_id">, filter: ObjectFilter | null | undefined): boolean {
  if (!filter) return true;
  if (filter.level === "ad") return r.ad_id === filter.meta_id;
  if (filter.level === "adset") return r.adset_id === filter.meta_id;
  return r.campaign_id === filter.meta_id;
}

/** 24 hourly buckets for one local date: Meta spend/impressions/clicks + Stripe sales.
 *  stripe_purchases counts acquisitions under the site's conversion definition; stripe_revenue_cents
 *  is everything paid in the site currency (renewals included), matching the daily series. */
export function buildHourlyBuckets(args: {
  date: string;
  timeZone: string;
  currency: string;
  definition: ConversionDefinition;
  insights: HourlyInsightRow[];
  payments: HourlyPaymentRow[];
  filter?: ObjectFilter | null;
  adParents?: AdParents;
}): { hours: HourBucket[]; totals: HourlyTotals } {
  const hours: HourBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour, spend_cents: 0, impressions: 0, clicks: 0, stripe_purchases: 0, stripe_revenue_cents: 0,
  }));
  for (const r of args.insights) {
    if (r.date !== args.date || !Number.isInteger(r.hour) || r.hour < 0 || r.hour > 23) continue;
    if (!insightMatchesFilter(r, args.filter)) continue;
    const b = hours[r.hour];
    b.spend_cents += Number(r.spend_cents) || 0;
    b.impressions += Number(r.impressions) || 0;
    b.clicks += Number(r.clicks) || 0;
  }
  const cur = args.currency.toLowerCase();
  for (const p of args.payments) {
    if (!p.paid_at || p.status === "pending") continue;
    if (p.currency.toLowerCase() !== cur) continue;
    if (!paymentMatchesFilter(p, args.filter, args.adParents)) continue;
    const local = localDateHour(p.paid_at, args.timeZone);
    if (!local || local.date !== args.date) continue;
    const b = hours[local.hour];
    b.stripe_revenue_cents += Number(p.amount_cents) || 0;
    if (isAcquisitionKind(p.kind, args.definition)) b.stripe_purchases++;
  }
  const totals: HourlyTotals = { spend_cents: 0, impressions: 0, clicks: 0, stripe_purchases: 0, stripe_revenue_cents: 0 };
  for (const b of hours) {
    totals.spend_cents += b.spend_cents;
    totals.impressions += b.impressions;
    totals.clicks += b.clicks;
    totals.stripe_purchases += b.stripe_purchases;
    totals.stripe_revenue_cents += b.stripe_revenue_cents;
  }
  return { hours, totals };
}

// ---- Live sales feed --------------------------------------------------------------------------

export interface LiveSalePaymentRow {
  id: string;
  paid_at: string;
  amount_cents: number;
  currency: string;
  kind: string;
  status: string;
  meta_ad_id: string | null;
  meta_campaign_id: string | null;
}

export interface LiveSale {
  id: string;
  paid_at: string;
  amount_cents: number;
  currency: string;
  kind: string;
  status: string;
  ad_name: string | null;
  campaign_name: string | null;
  attributed: boolean;
}

/** Maps payment rows to the live feed shape. The campaign comes from the payment, else from the ad's
 *  parent campaign (adCampaigns: ad id -> campaign id). Builds a NEW object field by field, so emails, Stripe
 *  customer ids or any other column that slips into the query can never reach the response. */
export function toLiveSales(rows: LiveSalePaymentRow[], names: Map<string, string | null>, adCampaigns?: Map<string, string | null>): LiveSale[] {
  return rows.map((p) => {
    const campaignId = p.meta_campaign_id ?? (p.meta_ad_id ? adCampaigns?.get(p.meta_ad_id) ?? null : null);
    return {
      id: String(p.id),
      paid_at: String(p.paid_at),
      amount_cents: Number(p.amount_cents) || 0,
      currency: String(p.currency ?? "").toLowerCase(),
      kind: String(p.kind),
      status: String(p.status),
      ad_name: p.meta_ad_id ? names.get(p.meta_ad_id) ?? null : null,
      campaign_name: campaignId ? names.get(campaignId) ?? null : null,
      attributed: !!(p.meta_ad_id || p.meta_campaign_id),
    };
  });
}

/** Count + revenue of the feed in the site currency (pending payments excluded). */
export function liveSalesTotals(sales: LiveSale[], currency: string): { count: number; revenue_cents: number } {
  const cur = currency.toLowerCase();
  let count = 0, revenue = 0;
  for (const s of sales) {
    if (s.currency !== cur || s.status === "pending") continue;
    count++;
    revenue += s.amount_cents;
  }
  return { count, revenue_cents: revenue };
}
