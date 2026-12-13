// Dashboard math. Stripe = ledger for money; Meta = ad delivery + Meta-attributed view.
// The two are reported side by side and never merged into one number.
import { type ConversionDefinition, isAcquisitionKind, type PaymentKind } from "./types.ts";

export interface InsightRow {
  date: string;
  campaign_id: string | null;
  adset_id: string | null;
  ad_id: string;
  spend_cents: number;
  impressions: number;
  clicks: number;
  link_clicks?: number;
  meta_purchases: number;
  meta_purchase_value_cents: number;
  fetched_at?: string;
}

export interface PaymentRow {
  id: string;
  kind: PaymentKind;
  amount_cents: number;
  currency: string;
  paid_at: string;
  status: string;
  refunded_cents: number;
  disputed_cents: number;
  attribution_id: string | null;
  meta_ad_id: string | null;
  meta_campaign_id: string | null;
  has_meta_identifiers?: boolean; // fbp/fbc present on the linked attribution
}

export interface AdjustmentRow {
  kind: "refund" | "dispute_opened" | "dispute_won" | "dispute_lost";
  amount_cents: number;
  currency: string;
  occurred_at: string;
}

export interface MetaEventRow {
  payment_id: string | null;
  status: string;
}

export interface Ratio {
  value: number | null;
  /** Shown instead of the value when it can't be computed, e.g. "No purchases". */
  label: string | null;
}

export interface Summary {
  currency: string;
  spend_cents: number;
  impressions: number;
  clicks: number;
  link_clicks: number;
  meta: {
    purchases: number;
    purchase_value_cents: number;
    cpa_cents: Ratio;
    roas: Ratio;
  };
  stripe: {
    purchases: number;               // acquisitions under the selected definition
    renewals: number;
    gross_cents: number;             // all paid payments in range (acquisitions + renewals)
    acquisition_gross_cents: number;
    refunds_cents: number;
    disputes_cents: number;
    net_cents: number;
    cpa_cents: Ratio;
    roas: Ratio;
    excluded_other_currency: number;
  };
  attribution_coverage: {
    eligible: number;
    with_attribution: number;
    with_meta_identifiers: number;
    capi_delivered: number;
    ratio: number | null;
  };
  freshness: {
    insights_fetched_at: string | null;
  };
}

export function cpa(spendCents: number, purchases: number): Ratio {
  if (purchases <= 0) return { value: null, label: "No purchases" };
  return { value: Math.round(spendCents / purchases), label: null };
}

export function roas(revenueCents: number, spendCents: number): Ratio {
  if (spendCents <= 0) return { value: null, label: "No spend" };
  return { value: Math.round((revenueCents / spendCents) * 100) / 100, label: null };
}

function inRange(isoTs: string, from: string, to: string): boolean {
  const d = isoTs.slice(0, 10);
  return d >= from && d <= to;
}

export function summarize(args: {
  from: string; // YYYY-MM-DD inclusive
  to: string;
  currency: string;
  definition: ConversionDefinition;
  insights: InsightRow[];
  payments: PaymentRow[];
  adjustments: AdjustmentRow[];
  metaEvents: MetaEventRow[];
}): Summary {
  const cur = args.currency.toLowerCase();
  let spend = 0, impressions = 0, clicks = 0, linkClicks = 0, metaPurchases = 0, metaValue = 0;
  let latestFetch: string | null = null;
  for (const r of args.insights) {
    if (r.date < args.from || r.date > args.to) continue;
    spend += r.spend_cents;
    impressions += r.impressions;
    clicks += r.clicks;
    linkClicks += r.link_clicks ?? 0;
    metaPurchases += r.meta_purchases;
    metaValue += r.meta_purchase_value_cents;
    if (r.fetched_at && (!latestFetch || r.fetched_at > latestFetch)) latestFetch = r.fetched_at;
  }

  const delivered = new Set(args.metaEvents.filter((e) => e.status === "sent" && e.payment_id).map((e) => e.payment_id as string));
  let purchases = 0, renewals = 0, gross = 0, acqGross = 0, excluded = 0;
  let eligible = 0, withAttr = 0, withIds = 0, capiOk = 0;
  for (const p of args.payments) {
    if (!inRange(p.paid_at, args.from, args.to)) continue;
    if (p.currency.toLowerCase() !== cur) {
      excluded++;
      continue;
    }
    gross += p.amount_cents;
    if (isAcquisitionKind(p.kind, args.definition)) {
      purchases++;
      acqGross += p.amount_cents;
      eligible++;
      if (p.attribution_id) withAttr++;
      if (p.has_meta_identifiers) withIds++;
      if (delivered.has(p.id)) capiOk++;
    } else if (p.kind === "subscription_renewal") {
      renewals++;
    }
  }

  let refunds = 0, disputes = 0;
  for (const a of args.adjustments) {
    if (!inRange(a.occurred_at, args.from, args.to) || a.currency.toLowerCase() !== cur) continue;
    if (a.kind === "refund") refunds += a.amount_cents;
    else if (a.kind === "dispute_lost") disputes += a.amount_cents;
  }
  const net = gross - refunds - disputes;

  return {
    currency: cur,
    spend_cents: spend,
    impressions,
    clicks,
    link_clicks: linkClicks,
    meta: {
      purchases: metaPurchases,
      purchase_value_cents: metaValue,
      cpa_cents: cpa(spend, metaPurchases),
      roas: roas(metaValue, spend),
    },
    stripe: {
      purchases,
      renewals,
      gross_cents: gross,
      acquisition_gross_cents: acqGross,
      refunds_cents: refunds,
      disputes_cents: disputes,
      net_cents: net,
      cpa_cents: cpa(spend, purchases),
      roas: roas(net, spend),
      excluded_other_currency: excluded,
    },
    attribution_coverage: {
      eligible,
      with_attribution: withAttr,
      with_meta_identifiers: withIds,
      capi_delivered: capiOk,
      // Coverage = usable Meta/browser identifiers AND successful CAPI delivery.
      ratio: eligible > 0 ? Math.round((Math.min(withIds, capiOk) / eligible) * 1000) / 1000 : null,
    },
    freshness: { insights_fetched_at: latestFetch },
  };
}

export interface DailyPoint {
  date: string;
  spend_cents: number;
  meta_purchases: number;
  meta_purchase_value_cents: number;
  stripe_purchases: number;
  stripe_revenue_cents: number;
}

export function dailySeries(args: {
  from: string;
  to: string;
  currency: string;
  definition: ConversionDefinition;
  insights: InsightRow[];
  payments: PaymentRow[];
}): DailyPoint[] {
  const map = new Map<string, DailyPoint>();
  const day = 86_400_000;
  for (let t = Date.parse(`${args.from}T00:00:00Z`); t <= Date.parse(`${args.to}T00:00:00Z`); t += day) {
    const d = new Date(t).toISOString().slice(0, 10);
    map.set(d, { date: d, spend_cents: 0, meta_purchases: 0, meta_purchase_value_cents: 0, stripe_purchases: 0, stripe_revenue_cents: 0 });
  }
  for (const r of args.insights) {
    const p = map.get(r.date);
    if (!p) continue;
    p.spend_cents += r.spend_cents;
    p.meta_purchases += r.meta_purchases;
    p.meta_purchase_value_cents += r.meta_purchase_value_cents;
  }
  for (const pay of args.payments) {
    if (pay.currency.toLowerCase() !== args.currency.toLowerCase()) continue;
    const p = map.get(pay.paid_at.slice(0, 10));
    if (!p) continue;
    p.stripe_revenue_cents += pay.amount_cents;
    if (isAcquisitionKind(pay.kind, args.definition)) p.stripe_purchases++;
  }
  return [...map.values()];
}

export interface ObjectMetrics {
  meta_id: string;
  level: "campaign" | "adset" | "ad";
  spend_cents: number;
  impressions: number;
  clicks: number;
  meta_purchases: number;
  meta_purchase_value_cents: number;
  stripe_purchases: number;
  stripe_revenue_cents: number;
  first_delivery_date: string | null;
  days_with_delivery: number;
  meta_cpa_cents: Ratio;
  stripe_cpa_cents: Ratio;
  meta_roas: Ratio;
  stripe_roas: Ratio;
}

/** Rolls insights + first-party purchases up to ad, ad set and campaign. First-party purchases are
 *  joined via utm_content={{ad.id}} / utm_campaign={{campaign.id}} captured by the site tracker. */
export function rollupByObject(args: {
  from: string;
  to: string;
  currency: string;
  definition: ConversionDefinition;
  insights: InsightRow[];
  payments: PaymentRow[];
  adParents: Map<string, { adset_id: string | null; campaign_id: string | null }>;
}): Map<string, ObjectMetrics> {
  const out = new Map<string, ObjectMetrics>();
  const deliveryDays = new Map<string, Set<string>>();
  const get = (id: string, level: ObjectMetrics["level"]): ObjectMetrics => {
    let m = out.get(id);
    if (!m) {
      m = {
        meta_id: id, level, spend_cents: 0, impressions: 0, clicks: 0, meta_purchases: 0, meta_purchase_value_cents: 0,
        stripe_purchases: 0, stripe_revenue_cents: 0, first_delivery_date: null, days_with_delivery: 0,
        meta_cpa_cents: cpa(0, 0), stripe_cpa_cents: cpa(0, 0), meta_roas: roas(0, 0), stripe_roas: roas(0, 0),
      };
      out.set(id, m);
    }
    return m;
  };
  for (const r of args.insights) {
    if (r.date < args.from || r.date > args.to) continue;
    const targets: Array<[string | null, ObjectMetrics["level"]]> = [[r.ad_id, "ad"], [r.adset_id, "adset"], [r.campaign_id, "campaign"]];
    for (const [id, level] of targets) {
      if (!id) continue;
      const m = get(id, level);
      m.spend_cents += r.spend_cents;
      m.impressions += r.impressions;
      m.clicks += r.clicks;
      m.meta_purchases += r.meta_purchases;
      m.meta_purchase_value_cents += r.meta_purchase_value_cents;
      if (r.spend_cents > 0 || r.impressions > 0) {
        if (!m.first_delivery_date || r.date < m.first_delivery_date) m.first_delivery_date = r.date;
        let s = deliveryDays.get(id);
        if (!s) deliveryDays.set(id, (s = new Set()));
        s.add(r.date);
      }
    }
  }
  for (const p of args.payments) {
    if (!inRange(p.paid_at, args.from, args.to) || p.currency.toLowerCase() !== args.currency.toLowerCase()) continue;
    if (!isAcquisitionKind(p.kind, args.definition)) continue;
    const targets: Array<[string | null, ObjectMetrics["level"]]> = [];
    if (p.meta_ad_id) {
      targets.push([p.meta_ad_id, "ad"]);
      const parents = args.adParents.get(p.meta_ad_id);
      if (parents?.adset_id) targets.push([parents.adset_id, "adset"]);
      if (parents?.campaign_id) targets.push([parents.campaign_id, "campaign"]);
      else if (p.meta_campaign_id) targets.push([p.meta_campaign_id, "campaign"]);
    } else if (p.meta_campaign_id) {
      targets.push([p.meta_campaign_id, "campaign"]);
    }
    for (const [id, level] of targets) {
      if (!id) continue;
      const m = get(id, level);
      m.stripe_purchases++;
      m.stripe_revenue_cents += p.amount_cents;
    }
  }
  for (const m of out.values()) {
    m.days_with_delivery = deliveryDays.get(m.meta_id)?.size ?? 0;
    m.meta_cpa_cents = cpa(m.spend_cents, m.meta_purchases);
    m.stripe_cpa_cents = cpa(m.spend_cents, m.stripe_purchases);
    m.meta_roas = roas(m.meta_purchase_value_cents, m.spend_cents);
    m.stripe_roas = roas(m.stripe_revenue_cents, m.spend_cents);
  }
  return out;
}
