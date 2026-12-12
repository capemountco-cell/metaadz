// Meta Marketing API mapping helpers. Pure.
import { majorStringToMinor } from "./money.ts";

/** Graph API version. Isolated here so an upgrade is a one-line change + re-test.
 *  Override at runtime with the META_GRAPH_VERSION secret. */
export const DEFAULT_GRAPH_VERSION = "v24.0";

/** URL tags we attach to every creative published by the app, so first-party Stripe
 *  purchases can be joined back to the exact campaign / ad set / ad. */
export const URL_TAGS =
  "utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}&utm_id={{campaign.id}}";

const NUMERIC_ID = /^\d{6,25}$/;

export function parseMetaIdsFromUtm(u: {
  utm_campaign?: string | null;
  utm_term?: string | null;
  utm_content?: string | null;
  utm_id?: string | null;
}): { campaignId?: string; adsetId?: string; adId?: string } {
  const pick = (v?: string | null) => (v && NUMERIC_ID.test(v.trim()) ? v.trim() : undefined);
  return {
    campaignId: pick(u.utm_campaign) ?? pick(u.utm_id),
    adsetId: pick(u.utm_term),
    adId: pick(u.utm_content),
  };
}

/** Builds an fbc value from a click id when the _fbc cookie is absent.
 *  Format: fb.<subdomainIndex>.<creationTimeMs>.<fbclid> */
export function fbcFromFbclid(fbclid: string, creationTimeMs: number): string {
  return `fb.1.${creationTimeMs}.${fbclid}`;
}

export function isValidFbp(v: string | null | undefined): boolean {
  return !!v && /^fb\.\d\.\d{10,13}\.\d+$/.test(v);
}

export function isValidFbc(v: string | null | undefined): boolean {
  return !!v && /^fb\.\d\.\d{10,13}\..+$/.test(v);
}

/** Purchase action types in priority order. We take the FIRST present to avoid double counting
 *  (Meta reports the same purchase under several overlapping action types). */
export const PURCHASE_ACTION_PRIORITY = [
  "omni_purchase",
  "offsite_conversion.fb_pixel_purchase",
  "purchase",
  "onsite_web_purchase",
];

interface ActionStat {
  action_type: string;
  value: string;
}

export function pickPurchaseStat(list: ActionStat[] | undefined | null): { type: string | null; value: number } {
  if (!list || list.length === 0) return { type: null, value: 0 };
  for (const t of PURCHASE_ACTION_PRIORITY) {
    const hit = list.find((a) => a.action_type === t);
    if (hit) return { type: t, value: Number(hit.value) || 0 };
  }
  return { type: null, value: 0 };
}

export interface InsightsRowNormalized {
  date: string;
  campaign_id: string | null;
  adset_id: string | null;
  ad_id: string;
  spend_cents: number;
  impressions: number;
  clicks: number;
  link_clicks: number;
  reach: number | null;
  frequency: number | null;
  meta_purchases: number;
  meta_purchase_value_cents: number;
  actions: unknown;
  account_currency: string | null;
}

// deno-lint-ignore no-explicit-any
export function normalizeInsightsRow(row: any, accountCurrency = "usd"): InsightsRowNormalized {
  const cur = String(row.account_currency ?? accountCurrency).toLowerCase();
  const purchases = pickPurchaseStat(row.actions);
  const purchaseValues: ActionStat[] = row.action_values ?? [];
  const valueStat = purchases.type ? purchaseValues.find((a) => a.action_type === purchases.type) : undefined;
  const linkClicks = (row.actions as ActionStat[] | undefined)?.find((a) => a.action_type === "link_click");
  return {
    date: row.date_start,
    campaign_id: row.campaign_id ?? null,
    adset_id: row.adset_id ?? null,
    ad_id: String(row.ad_id),
    spend_cents: majorStringToMinor(row.spend, cur),
    impressions: Number(row.impressions ?? 0),
    clicks: Number(row.clicks ?? 0),
    link_clicks: Number(linkClicks?.value ?? row.inline_link_clicks ?? 0),
    reach: row.reach !== undefined ? Number(row.reach) : null,
    frequency: row.frequency !== undefined ? Number(row.frequency) : null,
    meta_purchases: purchases.value,
    meta_purchase_value_cents: valueStat ? majorStringToMinor(valueStat.value, cur) : 0,
    actions: row.actions ?? null,
    account_currency: row.account_currency ?? null,
  };
}

export const INSIGHTS_FIELDS = [
  "date_start",
  "date_stop",
  "account_currency",
  "campaign_id",
  "adset_id",
  "ad_id",
  "spend",
  "impressions",
  "clicks",
  "inline_link_clicks",
  "reach",
  "frequency",
  "actions",
  "action_values",
].join(",");

/** Meta error codes that mean "back off and retry later". */
export function isRateLimitError(body: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const code = Number((body as any)?.error?.code);
  return [4, 17, 32, 613, 80000, 80003, 80004, 80014].includes(code);
}

/** Meta error codes that mean the token is expired/revoked. */
export function isAuthError(body: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const err = (body as any)?.error;
  return Number(err?.code) === 190 || Number(err?.code) === 102;
}

export function normalizeAdAccountId(id: string): string {
  const trimmed = id.trim();
  return trimmed.startsWith("act_") ? trimmed : `act_${trimmed}`;
}

/** Splits a date range into chunks (Meta handles <= ~30 day sync queries reliably). */
export function chunkDateRange(since: string, until: string, maxDays = 30): Array<{ since: string; until: string }> {
  const out: Array<{ since: string; until: string }> = [];
  const day = 86_400_000;
  let start = Date.parse(`${since}T00:00:00Z`);
  const end = Date.parse(`${until}T00:00:00Z`);
  while (start <= end) {
    const stop = Math.min(start + (maxDays - 1) * day, end);
    out.push({ since: new Date(start).toISOString().slice(0, 10), until: new Date(stop).toISOString().slice(0, 10) });
    start = stop + day;
  }
  return out;
}
