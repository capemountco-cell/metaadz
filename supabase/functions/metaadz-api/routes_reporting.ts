import { cpa, type ObjectMetrics, roas } from "../_shared/core/metrics.ts";
import { audit, must } from "../_shared/db.ts";
import { dateParam, HttpError, oneOf, optInt, optString } from "../_shared/http.ts";
import { metaErrorToHttp, metaGetAll } from "../_shared/meta.ts";
import { metaCreds, syncInsights, syncObjects } from "../_shared/metaSync.ts";
import { applyObjectChange } from "../_shared/publisher.ts";
import { buildSummary, objectRollup } from "../_shared/reporting.ts";
import { sendMetaEvents } from "../_shared/capiSender.ts";
import { randomToken } from "../_shared/core/crypto.ts";
import { type Router, requireConfirm } from "./router.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

const iso = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

export const METRIC_DEFINITIONS = {
  stripe_purchases: "Distinct first paid acquisition transactions under your conversion definition, from Stripe webhooks. Webhook retries are de-duplicated.",
  stripe_revenue: "Amount paid in Stripe in the site currency. Refunds and lost disputes are shown separately; net = gross - refunds - lost disputes.",
  meta_purchases: "Purchases Meta attributes to your ads (Insights), using the ad account's attribution setting. Labelled with fetch time.",
  cpa: "Spend / purchases. Shown as \"No purchases\" when there are none.",
  roas: "Revenue / spend. Stripe ROAS uses net Stripe revenue; Meta ROAS uses Meta-attributed purchase value.",
  attribution_coverage: "Share of Stripe purchases that had Meta browser identifiers (fbp/fbc) AND a successful Conversions API delivery.",
};

function emptyMetrics(id: string, level: ObjectMetrics["level"]): ObjectMetrics {
  return {
    meta_id: id, level, spend_cents: 0, impressions: 0, clicks: 0, meta_purchases: 0, meta_purchase_value_cents: 0, stripe_purchases: 0,
    stripe_revenue_cents: 0, first_delivery_date: null, days_with_delivery: 0, meta_cpa_cents: cpa(0, 0), stripe_cpa_cents: cpa(0, 0), meta_roas: roas(0, 0), stripe_roas: roas(0, 0),
  };
}

function csv(rows: AnyObj[], cols: string[]): string {
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    // Neutralise spreadsheet formula injection.
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

export function registerReportingRoutes(r: Router): void {
  r.add("GET", "/dashboard/summary", async (c) => {
    const site = await c.site();
    const from = dateParam(c.url, "from", iso(-6));
    const to = dateParam(c.url, "to", iso(0));
    const { summary, series } = await buildSummary(c.db, site, from, to);
    const lastObjects = must(await c.db.from("metaadz_sync_runs").select("finished_at, status, detail").eq("site_id", site.id).eq("kind", "objects").order("started_at", { ascending: false }).limit(1).maybeSingle(), "loading sync status");
    const lastInsights = must(await c.db.from("metaadz_sync_runs").select("finished_at, status, detail").eq("site_id", site.id).eq("kind", "insights").order("started_at", { ascending: false }).limit(1).maybeSingle(), "loading sync status");
    const settings = await c.settings();
    const stale = !summary.freshness.insights_fetched_at ||
      Date.now() - Date.parse(summary.freshness.insights_fetched_at) > settings.stale_insights_hours * 3_600_000;
    return {
      from, to, site: { id: site.id, name: site.name, domain: site.domain, currency: site.currency, timezone: site.timezone, attribution_window: site.attribution_window, conversion_definition: site.conversion_definition, season_end_date: site.season_end_date },
      summary, series, definitions: METRIC_DEFINITIONS,
      sync: { insights: lastInsights, objects: lastObjects, insights_stale: stale },
    };
  });

  r.add("GET", "/campaigns", async (c) => {
    const site = await c.site();
    const from = dateParam(c.url, "from", iso(-6));
    const to = dateParam(c.url, "to", iso(0));
    const objects = must(await c.db.from("metaadz_meta_objects").select("*").eq("site_id", site.id).order("name"), "loading campaigns") as AnyObj[];
    const metrics = await objectRollup(c.db, site, from, to);
    const withM = (o: AnyObj) => ({
      meta_id: o.meta_id, level: o.level, name: o.name, status: o.status, effective_status: o.effective_status, objective: o.objective,
      daily_budget_cents: o.daily_budget_cents, lifetime_budget_cents: o.lifetime_budget_cents, created_by_app: o.created_by_app,
      creative: o.creative ?? null, metrics: metrics.get(o.meta_id) ?? emptyMetrics(o.meta_id, o.level),
    });
    const ads = objects.filter((o) => o.level === "ad");
    const adsets = objects.filter((o) => o.level === "adset");
    const campaigns = objects.filter((o) => o.level === "campaign").map((camp) => ({
      ...withM(camp),
      children: adsets.filter((s) => s.parent_meta_id === camp.meta_id).map((s) => ({
        ...withM(s),
        children: ads.filter((a) => a.parent_meta_id === s.meta_id).map(withM),
      })),
    }));
    const fetched = must(await c.db.from("metaadz_insights_daily").select("fetched_at").eq("site_id", site.id).order("fetched_at", { ascending: false }).limit(1).maybeSingle(), "loading freshness") as AnyObj | null;
    return { from, to, currency: site.currency, insights_fetched_at: fetched?.fetched_at ?? null, campaigns };
  });

  r.add("GET", "/objects/:metaId", async (c) => {
    const site = await c.site();
    const from = dateParam(c.url, "from", iso(-13));
    const to = dateParam(c.url, "to", iso(0));
    const obj = must(await c.db.from("metaadz_meta_objects").select("*").eq("site_id", site.id).eq("meta_id", c.params.metaId).maybeSingle(), "loading object") as AnyObj | null;
    if (!obj) throw new HttpError(404, "not_found", "Not found. Try syncing.");
    const col = obj.level === "ad" ? "ad_id" : obj.level === "adset" ? "adset_id" : "campaign_id";
    const daily = must(await c.db.from("metaadz_insights_daily").select("date, spend_cents, impressions, clicks, link_clicks, meta_purchases, meta_purchase_value_cents, fetched_at").eq("site_id", site.id).eq(col, obj.meta_id).gte("date", from).lte("date", to).order("date"), "loading daily");
    const payCol = obj.level === "campaign" ? "meta_campaign_id" : "meta_ad_id";
    let conversions: AnyObj[] = [];
    if (obj.level !== "adset") {
      conversions = must(await c.db.from("metaadz_payments").select("id, kind, amount_cents, currency, paid_at, status, refunded_cents").eq("site_id", site.id).eq(payCol, obj.meta_id).order("paid_at", { ascending: false }).limit(100), "loading conversions") as AnyObj[];
    } else {
      const childAds = must(await c.db.from("metaadz_meta_objects").select("meta_id").eq("site_id", site.id).eq("parent_meta_id", obj.meta_id), "loading ads") as AnyObj[];
      if (childAds.length) conversions = must(await c.db.from("metaadz_payments").select("id, kind, amount_cents, currency, paid_at, status, refunded_cents").eq("site_id", site.id).in("meta_ad_id", childAds.map((a) => a.meta_id)).order("paid_at", { ascending: false }).limit(100), "loading conversions") as AnyObj[];
    }
    const metrics = (await objectRollup(c.db, site, from, to)).get(obj.meta_id) ?? emptyMetrics(obj.meta_id, obj.level);

    let breakdowns: AnyObj | null = null;
    if (c.url.searchParams.get("breakdowns") === "1") {
      const creds = await metaCreds(c.db, site.id);
      if (creds) {
        try {
          const fields = "spend,impressions,clicks,actions,action_values";
          const placement = await metaGetAll<AnyObj>(`${obj.meta_id}/insights`, creds.token, { fields, time_range: { since: from, until: to }, breakdowns: "publisher_platform,platform_position" }, 3);
          const device = await metaGetAll<AnyObj>(`${obj.meta_id}/insights`, creds.token, { fields, time_range: { since: from, until: to }, breakdowns: "impression_device" }, 3);
          breakdowns = { placement, device, fetched_at: new Date().toISOString() };
        } catch (e) {
          breakdowns = { error: metaErrorToHttp(e).message };
        }
      }
    }
    return { object: obj, metrics, daily, conversions, breakdowns, currency: site.currency, from, to };
  });

  r.add("GET", "/insights", async (c) => {
    const site = await c.site();
    const from = dateParam(c.url, "from", iso(-6));
    const to = dateParam(c.url, "to", iso(0));
    return must(await c.db.from("metaadz_insights_daily").select("*").eq("site_id", site.id).gte("date", from).lte("date", to).order("date").limit(10000), "loading insights");
  });

  r.add("POST", "/sync", async (c) => {
    const site = await c.site();
    const kind = oneOf(c.body, "kind", ["insights", "objects", "all"] as const) ?? "all";
    const since = optString(c.body, "since", 10) ?? undefined;
    if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new HttpError(400, "invalid_input", "since must be YYYY-MM-DD.");
    const out: AnyObj = {};
    if (kind !== "insights") out.objects = await syncObjects(c.db, site);
    if (kind !== "objects") out.insights = await syncInsights(c.db, site, { since });
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /sync", action: `sync_${kind}`, detail: out });
    return out;
  });

  // ---- Conversions (Stripe ledger + CAPI delivery) ---------------------
  r.add("GET", "/conversions", async (c) => {
    const site = await c.site();
    const limit = Math.min(Number(c.url.searchParams.get("limit") ?? 50), 200);
    let q = c.db.from("metaadz_payments")
      .select("id, ledger_key, kind, amount_cents, currency, paid_at, status, refunded_cents, disputed_cents, is_acquisition, livemode, stripe_checkout_session_id, stripe_invoice_id, stripe_subscription_id, meta_ad_id, meta_campaign_id, event_source_url, visitor_attribution:metaadz_visitor_attribution(fbp, fbc, utm_source, utm_campaign, utm_content, consent_state, first_touch_at), meta_events:metaadz_meta_events(id, event_id, event_name, status, attempts, error, sent_at, test_event_code), payment_adjustments:metaadz_payment_adjustments(kind, amount_cents, occurred_at)")
      .eq("site_id", site.id).order("paid_at", { ascending: false }).limit(limit);
    const before = c.url.searchParams.get("before");
    if (before) q = q.lt("paid_at", before);
    const rows = must(await q, "loading conversions") as AnyObj[];
    return rows.map((p) => {
      const a = p.visitor_attribution;
      return {
        ...p,
        attribution_fields: a ? { fbp: !!a.fbp, fbc: !!a.fbc, utm_source: a.utm_source, utm_campaign: a.utm_campaign, utm_content: a.utm_content, consent: a.consent_state, first_touch_at: a.first_touch_at } : null,
        visitor_attribution: undefined,
      };
    });
  });

  r.add("POST", "/conversions/:paymentId/resend", async (c) => {
    const site = await c.site();
    const ev = must(await c.db.from("metaadz_meta_events").select("id, status").eq("site_id", site.id).eq("payment_id", c.params.paymentId).maybeSingle(), "loading event") as AnyObj | null;
    if (!ev) throw new HttpError(404, "not_found", "No Meta event for this payment (it may not count as a conversion under your definition).");
    if (ev.status === "sent") throw new HttpError(409, "already_sent", "Already delivered. Meta de-duplicates by event_id, so resending won't double count, but it isn't needed.");
    must(await c.db.from("metaadz_meta_events").update({ status: "queued", attempts: 0, next_attempt_at: new Date().toISOString(), error: null }).eq("id", ev.id), "requeueing");
    const res = await sendMetaEvents(c.db, { eventIds: [ev.id] });
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /conversions/:id/resend", action: "capi_resend", target: c.params.paymentId, detail: res });
    return res;
  });

  r.add("POST", "/conversions/test-event", async (c) => {
    const site = await c.site();
    if (!site.capi_test_event_code) throw new HttpError(422, "no_test_code", "Add the Test Events code from Meta Events Manager in Settings first.");
    const ev = must(await c.db.from("metaadz_meta_events").insert({
      owner_id: site.owner_id, site_id: site.id, event_id: `test_${randomToken(8)}`, event_name: "Purchase",
      event_time: new Date().toISOString(), value_cents: 4990, currency: site.currency.toLowerCase(), status: "queued", test_event_code: site.capi_test_event_code,
    }).select("id").single(), "creating test event") as AnyObj;
    const res = await sendMetaEvents(c.db, { eventIds: [ev.id] });
    const after = must(await c.db.from("metaadz_meta_events").select("status, response, error").eq("id", ev.id).single(), "loading result");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /conversions/test-event", action: "capi_test_event", detail: res });
    return { ...res, event: after, hint: "Open Events Manager > Test events to confirm Meta received it." };
  });

  // ---- Object controls (status / budget). Activation requires explicit confirmation. ----
  r.add("POST", "/objects/:metaId/status", async (c) => {
    const site = await c.site();
    const settings = await c.settings();
    const status = oneOf(c.body, "status", ["ACTIVE", "PAUSED"] as const);
    if (!status) throw new HttpError(400, "invalid_input", "status is required.");
    if (status === "ACTIVE") {
      if (settings.kill_switch) throw new HttpError(409, "kill_switch", "Kill switch is on.");
      requireConfirm(c.body, "start spending on this object");
    }
    const result = await applyObjectChange(c.db, site, c.params.metaId, { status });
    await c.db.from("metaadz_automation_actions").insert({
      owner_id: site.owner_id, site_id: site.id, action: status === "ACTIVE" ? "activate" : "pause", object_level: "manual", object_meta_id: c.params.metaId,
      before_value: result.before, after_value: result.after, actor: c.actor, status: "executed", reason: "Manual change in app", executed_at: new Date().toISOString(),
    });
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /objects/:id/status", action: `set_status_${status}`, target: c.params.metaId, detail: result });
    return result;
  });

  r.add("POST", "/objects/:metaId/budget", async (c) => {
    const site = await c.site();
    const settings = await c.settings();
    if (settings.kill_switch) throw new HttpError(409, "kill_switch", "Kill switch is on.");
    const cents = optInt(c.body, "daily_budget_cents", 100, 100_000_000);
    if (!cents) throw new HttpError(400, "invalid_input", "daily_budget_cents is required.");
    if (settings.account_daily_budget_cap_cents && cents > settings.account_daily_budget_cap_cents) {
      throw new HttpError(422, "budget_cap", "That exceeds your account daily budget cap.");
    }
    requireConfirm(c.body, "change this budget");
    const result = await applyObjectChange(c.db, site, c.params.metaId, { daily_budget_cents: cents });
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /objects/:id/budget", action: "set_budget", target: c.params.metaId, detail: result });
    return result;
  });

  // ---- Exports ----------------------------------------------------------
  r.add("GET", "/export/:kind", async (c) => {
    const site = await c.site();
    const from = dateParam(c.url, "from", iso(-29));
    const to = dateParam(c.url, "to", iso(0));
    let body: string;
    if (c.params.kind === "conversions.csv") {
      const rows = must(await c.db.from("metaadz_payments").select("paid_at, kind, amount_cents, currency, status, refunded_cents, is_acquisition, meta_campaign_id, meta_ad_id, stripe_checkout_session_id, stripe_invoice_id, livemode").eq("site_id", site.id).gte("paid_at", `${from}T00:00:00Z`).lte("paid_at", `${to}T23:59:59.999Z`).order("paid_at"), "exporting") as AnyObj[];
      body = csv(rows, ["paid_at", "kind", "amount_cents", "currency", "status", "refunded_cents", "is_acquisition", "meta_campaign_id", "meta_ad_id", "stripe_checkout_session_id", "stripe_invoice_id", "livemode"]);
    } else if (c.params.kind === "insights.csv") {
      const rows = must(await c.db.from("metaadz_insights_daily").select("date, campaign_id, adset_id, ad_id, spend_cents, impressions, clicks, link_clicks, meta_purchases, meta_purchase_value_cents, attribution_setting, fetched_at").eq("site_id", site.id).gte("date", from).lte("date", to).order("date"), "exporting") as AnyObj[];
      body = csv(rows, ["date", "campaign_id", "adset_id", "ad_id", "spend_cents", "impressions", "clicks", "link_clicks", "meta_purchases", "meta_purchase_value_cents", "attribution_setting", "fetched_at"]);
    } else if (c.params.kind === "actions.csv") {
      const rows = must(await c.db.from("metaadz_automation_actions").select("created_at, action, object_level, object_meta_id, object_name, status, actor, reason, before_value, after_value, error").eq("site_id", site.id).order("created_at"), "exporting") as AnyObj[];
      body = csv(rows, ["created_at", "action", "object_level", "object_meta_id", "object_name", "status", "actor", "reason", "before_value", "after_value", "error"]);
    } else {
      throw new HttpError(404, "not_found", "Unknown export.");
    }
    return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${site.domain}-${c.params.kind}"` } });
  });
}
