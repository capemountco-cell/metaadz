// Hourly view and live sales feed. Read-only; site ownership is checked by c.site().
import { isValidTimeZone, liveSalesTotals, localDate, type LiveSalePaymentRow, type ObjectFilter, type ObjectLevel, startOfLocalDayUtc, toLiveSales } from "../_shared/core/hourly.ts";
import { must } from "../_shared/db.ts";
import { dateParam, HttpError } from "../_shared/http.ts";
import { buildHourly } from "../_shared/reporting.ts";
import type { Router } from "./router.ts";

const LEVELS: readonly ObjectLevel[] = ["ad", "adset", "campaign"];
const META_ID = /^\d{1,30}$/;

function siteTimeZone(tz: string): string {
  if (!isValidTimeZone(tz)) throw new HttpError(422, "invalid_timezone", "The site's timezone isn't valid. Fix it in Settings.");
  return tz;
}

export function registerLiveRoutes(r: Router): void {
  // GET /reporting/hourly?site_id=..&date=YYYY-MM-DD[&level=ad|adset|campaign&meta_id=..]
  r.add("GET", "/reporting/hourly", async (c) => {
    const site = await c.site();
    const tz = siteTimeZone(site.timezone);
    const date = dateParam(c.url, "date", localDate(new Date(), tz));
    const level = c.url.searchParams.get("level");
    const metaId = c.url.searchParams.get("meta_id");
    let filter: ObjectFilter | null = null;
    if (level || metaId) {
      if (!level || !(LEVELS as readonly string[]).includes(level)) throw new HttpError(400, "invalid_input", "level must be ad, adset or campaign.");
      if (!metaId || !META_ID.test(metaId)) throw new HttpError(400, "invalid_input", "meta_id must be a Meta object id.");
      filter = { level: level as ObjectLevel, meta_id: metaId };
    }
    return await buildHourly(c.db, site, date, filter);
  });

  // GET /sales/live?site_id=..[&since=ISO]  newest first, max 100. No personal data is ever returned.
  r.add("GET", "/sales/live", async (c) => {
    const site = await c.site();
    const tz = siteTimeZone(site.timezone);
    const sinceRaw = c.url.searchParams.get("since");
    let since: string;
    if (sinceRaw) {
      const ms = Date.parse(sinceRaw);
      if (!Number.isFinite(ms) || sinceRaw.length > 40) throw new HttpError(400, "invalid_input", "since must be an ISO timestamp.");
      since = new Date(ms).toISOString();
    } else {
      since = startOfLocalDayUtc(localDate(new Date(), tz), tz).toISOString();
    }
    // Explicit column list: never select email hashes, Stripe customer ids or attribution details.
    const rows = must(
      await c.db.from("metaadz_payments").select("id, paid_at, amount_cents, currency, kind, status, meta_ad_id, meta_campaign_id")
        .eq("site_id", site.id).gte("paid_at", since).order("paid_at", { ascending: false }).limit(100),
      "loading sales",
    ) as LiveSalePaymentRow[];
    const names = new Map<string, string | null>();
    const adCampaigns = new Map<string, string | null>();
    const loadNames = async (ids: string[]) => {
      if (!ids.length) return;
      const objs = must(
        await c.db.from("metaadz_meta_objects").select("meta_id, name, level, campaign_meta_id").eq("site_id", site.id).in("meta_id", ids),
        "loading ad names",
      ) as Array<{ meta_id: string; name: string | null; level: string; campaign_meta_id: string | null }>;
      for (const o of objs) {
        names.set(o.meta_id, o.name);
        if (o.level === "ad") adCampaigns.set(o.meta_id, o.campaign_meta_id);
      }
    };
    await loadNames([...new Set(rows.flatMap((p) => [p.meta_ad_id, p.meta_campaign_id]).filter((v): v is string => !!v))]);
    await loadNames([...new Set([...adCampaigns.values()].filter((v): v is string => !!v && !names.has(v)))]);
    const sales = toLiveSales(rows, names, adCampaigns);
    return { since, timezone: tz, currency: site.currency, totals: liveSalesTotals(sales, site.currency), sales };
  });
}
