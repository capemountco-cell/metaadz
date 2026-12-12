import { OCS_BRAND_PROFILE, OCS_DOMAIN, OCS_SEASON, OCS_SEED_CREATIVES, OCS_TARGETING_POLICY, OCS_UNIT_ECONOMICS } from "../_shared/core/copyKit.ts";
import { normalizeEconomics } from "../_shared/core/economics.ts";
import { normalizePolicy } from "../_shared/core/targeting.ts";
import { type BrandProfile, lintCreative } from "../_shared/core/creativeLint.ts";
import { audit, type Db, must, type Site } from "../_shared/db.ts";
import { HttpError, oneOf, optBool, optInt, optString, reqString, UUID } from "../_shared/http.ts";
import type { Router } from "./router.ts";

const DEFINITIONS = ["one_time_purchase", "first_subscription_payment", "any_paid_checkout"] as const;

function normalizeDomain(d: string): string {
  const s = d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) throw new HttpError(400, "invalid_input", "Enter a domain like example.com.");
  return s;
}

export async function seedCopyKit(db: Db, site: Site): Promise<number> {
  const profile = site.brand_profile as BrandProfile;
  const rows = OCS_SEED_CREATIVES.map((c) => ({
    owner_id: site.owner_id, site_id: site.id, source: "copy_kit", ...c, lint: lintCreative(c, profile),
  }));
  const ins = must(await db.from("metaadz_creative_drafts").insert(rows).select("id"), "seeding copy kit") as unknown[];
  return ins.length;
}

export async function seedDefaultRules(db: Db, site: Site, targetCpaCents: number | null): Promise<void> {
  const base = { owner_id: site.owner_id, site_id: site.id, dry_run: true, require_approval: true, target_cpa_cents: targetCpaCents };
  must(await db.from("metaadz_automation_rules").insert([
    { ...base, name: "Pause ads with no paid orders", kind: "pause_no_purchases", scope_level: "ad", conditions: { min_days: 3, min_spend_multiple_of_target_cpa: 2 } },
    { ...base, name: "Pause ads with CPA far above target", kind: "pause_high_cpa", scope_level: "ad", conditions: { min_days: 3, cpa_multiple: 2.5 } },
    { ...base, name: "Scale proven ad sets gradually", kind: "scale_winner", scope_level: "adset", budget_cap_cents: null, conditions: { min_purchases: 3, window_days: 3, increase_pct: 20 } },
    ...(site.season_end_date ? [{ ...base, name: "Pause campaigns when the season ends", kind: "season_end_pause", scope_level: "campaign", conditions: {} }] : []),
  ]), "creating default rules");
}

/** OCS Christmas rules: judge fast, cut ads with no sale at $25 and money-losers at break-even, scale only what profits and spends its budget.
 *  They follow the owner's automation mode (dry run / approval / auto) rather than each being held in dry run. */
export async function seedOcsRules(db: Db, site: Site): Promise<void> {
  const base = { owner_id: site.owner_id, site_id: site.id, dry_run: false, require_approval: false, target_cpa_cents: OCS_SEASON.suggested_target_cpa_cents };
  const be = OCS_SEASON.break_even_cpa_cents;
  must(await db.from("metaadz_automation_rules").insert([
    {
      ...base, name: "Pause ads that spend $25 with no sale", kind: "pause_no_purchases", scope_level: "ad", cooldown_hours: 24,
      conditions: { min_days: 0, min_spend_cents: OCS_SEASON.no_sale_cutoff_cents, min_spend_multiple_of_target_cpa: 0, min_attribution_coverage: 0.5 },
    },
    {
      ...base, name: "Pause ads losing money per sale", kind: "pause_high_cpa", scope_level: "ad", cooldown_hours: 24,
      conditions: { min_days: 0, min_spend_cents: OCS_SEASON.loser_check_min_spend_cents, cpa_multiple: Math.round((be / OCS_SEASON.suggested_target_cpa_cents) * 100) / 100 },
    },
    {
      ...base, name: "Double down on profitable ad sets", kind: "scale_winner", scope_level: "adset", cooldown_hours: 22,
      budget_cap_cents: OCS_SEASON.boost.cap_cents,
      conditions: { min_purchases: 2, window_days: 1, increase_pct: 25, min_budget_utilization: 0.9, stop_scaling_days_before_season_end: 1 },
    },
    { ...base, name: "Pause everything after Christmas Eve", kind: "season_end_pause", scope_level: "campaign", conditions: { pause_at: OCS_SEASON.pause_at } },
  ]), "creating OCS rules");
}

/** Fills in the owner's daily cap and boost window from the OCS plan, only where they're still unset. */
async function applyOcsBudgetDefaults(db: Db, ownerId: string): Promise<void> {
  const s = must(await db.from("metaadz_owner_settings").select("account_daily_budget_cap_cents, boost_daily_budget_cap_cents").eq("owner_id", ownerId).maybeSingle(), "loading settings") as
    | { account_daily_budget_cap_cents: number | null; boost_daily_budget_cap_cents: number | null }
    | null;
  const patch: Record<string, unknown> = {};
  if (!s?.account_daily_budget_cap_cents) patch.account_daily_budget_cap_cents = OCS_SEASON.account_daily_cap_cents;
  if (!s?.boost_daily_budget_cap_cents) {
    patch.boost_daily_budget_cap_cents = OCS_SEASON.boost.cap_cents;
    patch.boost_from = OCS_SEASON.boost.from;
    patch.boost_to = OCS_SEASON.boost.to;
  }
  if (Object.keys(patch).length === 0) return;
  if (s) must(await db.from("metaadz_owner_settings").update(patch).eq("owner_id", ownerId), "saving budget defaults");
  else must(await db.from("metaadz_owner_settings").insert({ owner_id: ownerId, ...patch }), "saving budget defaults");
}

export function registerSiteRoutes(r: Router): void {
  r.add("GET", "/sites", async (c) => {
    return must(await c.db.from("metaadz_sites").select("*").eq("owner_id", c.userId).order("is_primary", { ascending: false }).order("created_at"), "loading sites");
  });

  r.add("POST", "/sites", async (c) => {
    const name = reqString(c.body, "name", 120);
    const domain = normalizeDomain(reqString(c.body, "domain", 253));
    const preset = oneOf(c.body, "preset", ["none", "ourchristmasstory"] as const) ?? (domain === OCS_DOMAIN ? "ourchristmasstory" : "none");
    const { count } = await c.db.from("metaadz_sites").select("id", { count: "exact", head: true }).eq("owner_id", c.userId);
    const isOcs = preset === "ourchristmasstory";
    const site = must(await c.db.from("metaadz_sites").insert({
      owner_id: c.userId,
      name,
      domain,
      is_primary: (count ?? 0) === 0 || isOcs,
      brand_profile: isOcs ? OCS_BRAND_PROFILE : { brand_name: name, domain },
      season_end_date: isOcs ? OCS_SEASON.season_end_date : null,
      conversion_definition: "one_time_purchase",
      targeting_policy: isOcs ? OCS_TARGETING_POLICY : { default_age_min: 30, default_age_max: 65, default_placements: "facebook_instagram_feeds" },
      unit_economics: isOcs ? OCS_UNIT_ECONOMICS : {},
    }).select("*").single(), "creating site") as Site;
    if (site.is_primary) await c.db.from("metaadz_sites").update({ is_primary: false }).eq("owner_id", c.userId).neq("id", site.id);
    let seeded = 0;
    if (isOcs) {
      seeded = await seedCopyKit(c.db, site);
      await seedOcsRules(c.db, site);
      await applyOcsBudgetDefaults(c.db, c.userId);
    } else {
      await seedDefaultRules(c.db, site, null);
    }
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /sites", action: "create_site", target: domain, detail: { preset, seeded } });
    return { site, seeded_creatives: seeded };
  });

  r.add("PATCH", "/sites/:id", async (c) => {
    if (!UUID.test(c.params.id)) throw new HttpError(400, "invalid_input", "Bad site id.");
    const b = c.body;
    const patch: Record<string, unknown> = {};
    const name = optString(b, "name", 120); if (name) patch.name = name;
    const def = oneOf(b, "conversion_definition", DEFINITIONS); if (def) patch.conversion_definition = def;
    const cur = optString(b, "currency", 3); if (cur) patch.currency = cur.toUpperCase();
    const tz = optString(b, "timezone", 64); if (tz) patch.timezone = tz;
    const renew = optBool(b, "send_capi_for_renewals"); if (renew !== undefined) patch.send_capi_for_renewals = renew;
    const capi = optBool(b, "capi_enabled"); if (capi !== undefined) patch.capi_enabled = capi;
    const tec = optString(b, "capi_test_event_code", 64); if (tec !== undefined) patch.capi_test_event_code = tec;
    const se = optString(b, "season_end_date", 10);
    if (se !== undefined) {
      if (se !== null && !/^\d{4}-\d{2}-\d{2}$/.test(se)) throw new HttpError(400, "invalid_input", "season_end_date must be YYYY-MM-DD.");
      patch.season_end_date = se;
    }
    if (Array.isArray(b.allowed_origins)) {
      patch.allowed_origins = (b.allowed_origins as unknown[]).filter((o): o is string => typeof o === "string" && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o)).slice(0, 20);
    }
    if (b.brand_profile && typeof b.brand_profile === "object") patch.brand_profile = b.brand_profile;
    try {
      if (b.targeting_policy !== undefined) patch.targeting_policy = normalizePolicy(b.targeting_policy);
      if (b.unit_economics !== undefined) patch.unit_economics = normalizeEconomics(b.unit_economics);
    } catch (msg) {
      throw new HttpError(400, "invalid_input", String(msg));
    }
    if (optBool(b, "is_primary") === true) {
      await c.db.from("metaadz_sites").update({ is_primary: false }).eq("owner_id", c.userId);
      patch.is_primary = true;
    }
    const site = must(await c.db.from("metaadz_sites").update(patch).eq("id", c.params.id).eq("owner_id", c.userId).select("*").maybeSingle(), "updating site");
    if (!site) throw new HttpError(404, "site_not_found", "Site not found.");
    await audit(c.db, { owner_id: c.userId, site_id: c.params.id, actor: c.actor, route: "PATCH /sites/:id", action: "update_site", detail: Object.keys(patch) });
    return site;
  });

  r.add("GET", "/settings", async (c) => c.settings());

  r.add("PATCH", "/settings", async (c) => {
    const b = c.body;
    const patch: Record<string, unknown> = {};
    const ks = optBool(b, "kill_switch"); if (ks !== undefined) patch.kill_switch = ks;
    const mode = oneOf(b, "automation_mode", ["dry_run", "approval", "auto"] as const);
    if (mode) {
      if (mode === "auto") {
        const s = await c.settings();
        const cap = b.account_daily_budget_cap_cents ?? s.account_daily_budget_cap_cents;
        if (!cap) throw new HttpError(422, "cap_required", "Set an account daily budget cap before turning on bounded auto mode.");
      }
      patch.automation_mode = mode;
    }
    const mad = optInt(b, "max_actions_per_day", 0, 500); if (mad !== undefined && mad !== null) patch.max_actions_per_day = mad;
    const cap = optInt(b, "account_daily_budget_cap_cents", 100, 100_000_000); if (cap !== undefined) patch.account_daily_budget_cap_cents = cap;
    const boost = optInt(b, "boost_daily_budget_cap_cents", 100, 100_000_000); if (boost !== undefined) patch.boost_daily_budget_cap_cents = boost;
    for (const k of ["boost_from", "boost_to"]) {
      const v = optString(b, k, 10);
      if (v === undefined) continue;
      if (v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, "invalid_input", `${k} must be YYYY-MM-DD.`);
      patch[k] = v;
    }
    const stale = optInt(b, "stale_insights_hours", 1, 72); if (stale !== undefined && stale !== null) patch.stale_insights_hours = stale;
    const ret = optInt(b, "data_retention_days", 30, 1825); if (ret !== undefined && ret !== null) patch.data_retention_days = ret;
    const nf = optBool(b, "notify_on_failed_actions"); if (nf !== undefined) patch.notify_on_failed_actions = nf;
    const tz = optString(b, "timezone", 64); if (tz) patch.timezone = tz;
    const cur = optString(b, "reporting_currency", 3); if (cur) patch.reporting_currency = cur.toUpperCase();
    await c.settings();
    const out = must(await c.db.from("metaadz_owner_settings").update(patch).eq("owner_id", c.userId).select("*").single(), "saving settings");
    if (patch.kill_switch === true) {
      // Cancel anything waiting to run.
      await c.db.from("metaadz_automation_actions").update({ status: "superseded", error: "Kill switch on" }).eq("owner_id", c.userId).in("status", ["recommended", "pending_approval", "approved"]);
    }
    await audit(c.db, { owner_id: c.userId, actor: c.actor, route: "PATCH /settings", action: "update_settings", detail: patch });
    return out;
  });

  r.add("GET", "/bootstrap", async (c) => {
    const settings = await c.settings();
    const sites = must(await c.db.from("metaadz_sites").select("*").eq("owner_id", c.userId).order("is_primary", { ascending: false }).order("created_at"), "loading sites");
    const connections = must(await c.db.from("metaadz_connected_assets").select("id, site_id, provider, ad_account_id, pixel_id, page_id, instagram_actor_id, stripe_account_id, display_name, status, status_detail, scopes, token_expires_at, connected_at, last_verified_at").eq("owner_id", c.userId), "loading connections");
    const { count } = await c.db.from("metaadz_alerts").select("id", { count: "exact", head: true }).eq("owner_id", c.userId).is("acknowledged_at", null);
    return { user_id: c.userId, settings, sites, connections, unread_alerts: count ?? 0 };
  });

  r.add("GET", "/alerts", async (c) => {
    return must(await c.db.from("metaadz_alerts").select("*").eq("owner_id", c.userId).order("created_at", { ascending: false }).limit(100), "loading alerts");
  });

  r.add("POST", "/alerts/:id/ack", async (c) => {
    must(await c.db.from("metaadz_alerts").update({ acknowledged_at: new Date().toISOString() }).eq("id", c.params.id).eq("owner_id", c.userId), "acknowledging alert");
    return { ok: true };
  });

  r.add("GET", "/audit", async (c) => {
    const limit = Math.min(Number(c.url.searchParams.get("limit") ?? 200), 1000);
    let q = c.db.from("metaadz_audit_log").select("*").eq("owner_id", c.userId).order("created_at", { ascending: false }).limit(limit);
    const siteId = c.url.searchParams.get("site_id");
    if (siteId) q = q.eq("site_id", siteId);
    return must(await q, "loading audit log");
  });

  r.add("POST", "/privacy/delete-visitor", async (c) => {
    const site = await c.site();
    const anon = optString(c.body, "anonymous_id", 128);
    const uid = optString(c.body, "user_id", 200);
    if (!anon && !uid) throw new HttpError(400, "invalid_input", "Provide anonymous_id or user_id.");
    let q = c.db.from("metaadz_visitor_attribution").delete().eq("site_id", site.id);
    q = anon ? q.eq("anonymous_id", anon) : q.eq("user_id", uid!);
    const deleted = must(await q.select("id"), "deleting visitor data") as unknown[];
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /privacy/delete-visitor", action: "privacy_delete", detail: { count: deleted.length } });
    return { deleted: deleted.length };
  });
}
