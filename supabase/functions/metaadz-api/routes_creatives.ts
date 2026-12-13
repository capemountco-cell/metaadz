import { OCS_VIDEO_HOOKS } from "../_shared/core/copyKit.ts";
import { type BrandProfile, type CreativeInput, lintCreative, META_CTA_TYPES } from "../_shared/core/creativeLint.ts";
import { siteScoreboard } from "../_shared/competitorSync.ts";
import { angleBrief, isCompetitorAngle } from "../_shared/core/competitors.ts";
import { localDate } from "../_shared/core/hourly.ts";
import { generateCreatives } from "../_shared/creativeAI.ts";
import { audit, must } from "../_shared/db.ts";
import { HttpError, oneOf, optInt, optString, reqString } from "../_shared/http.ts";
import { publishDraft, validateDraft } from "../_shared/publisher.ts";
import { seedCopyKit } from "./routes_sites.ts";
import type { Router } from "./router.ts";
import { applyPolicyDefaults, type TargetingPolicy } from "../_shared/core/targeting.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

function creativeFields(b: AnyObj, partial: boolean): AnyObj {
  const out: AnyObj = {};
  const s = (k: string, max: number, required: boolean) => {
    const v = required && !partial ? reqString(b, k, max) : optString(b, k, max);
    if (v !== undefined) out[k] = v;
  };
  s("headline", 255, true);
  s("primary_text", 2200, true);
  s("description", 255, false);
  s("destination_url", 2000, true);
  s("image_url", 2000, false);
  s("video_brief", 4000, false);
  s("cta_label", 80, false);
  s("angle", 60, false);
  const cta = oneOf(b, "call_to_action", META_CTA_TYPES);
  if (cta) out.call_to_action = cta;
  return out;
}

export function registerCreativeRoutes(r: Router): void {
  r.add("GET", "/copy-kit", async (c) => {
    const site = await c.site();
    const profile = site.brand_profile as BrandProfile;
    return { brand_profile: profile, video_hooks: site.domain === "ourchristmasstory.org" ? OCS_VIDEO_HOOKS : [] };
  });

  r.add("GET", "/creatives", async (c) => {
    const site = await c.site();
    const status = c.url.searchParams.get("status");
    let q = c.db.from("metaadz_creative_drafts").select("*").eq("site_id", site.id).order("created_at", { ascending: false }).limit(200);
    q = status ? q.eq("status", status) : q.neq("status", "archived");
    return must(await q, "loading creatives");
  });

  r.add("POST", "/creatives", async (c) => {
    const site = await c.site();
    const f = creativeFields(c.body, false);
    f.call_to_action ??= "LEARN_MORE";
    const lint = lintCreative(f as CreativeInput, site.brand_profile as BrandProfile);
    const row = must(await c.db.from("metaadz_creative_drafts").insert({ owner_id: c.userId, site_id: site.id, source: "manual", ...f, lint }).select("*").single(), "saving creative");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /creatives", action: "create_creative", target: (row as AnyObj).id });
    return row;
  });

  r.add("PATCH", "/creatives/:id", async (c) => {
    const site = await c.site();
    const existing = must(await c.db.from("metaadz_creative_drafts").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading creative") as AnyObj | null;
    if (!existing) throw new HttpError(404, "not_found", "Creative not found.");
    const f = creativeFields(c.body, true);
    const merged = { ...existing, ...f };
    const lint = lintCreative(merged as CreativeInput, site.brand_profile as BrandProfile);
    // Any copy change sends an approved creative back to draft for re-approval.
    const status = Object.keys(f).length > 0 && existing.status === "approved" ? "draft" : existing.status;
    const row = must(await c.db.from("metaadz_creative_drafts").update({ ...f, lint, status, approved_at: status === "draft" ? null : existing.approved_at }).eq("id", existing.id).select("*").single(), "saving creative");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "PATCH /creatives/:id", action: "edit_creative", target: existing.id, detail: Object.keys(f) });
    return row;
  });

  r.add("POST", "/creatives/:id/approve", async (c) => {
    const site = await c.site();
    const existing = must(await c.db.from("metaadz_creative_drafts").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading creative") as AnyObj | null;
    if (!existing) throw new HttpError(404, "not_found", "Creative not found.");
    const lint = lintCreative(existing as CreativeInput, site.brand_profile as BrandProfile);
    if (lint.some((i) => i.severity === "error")) throw new HttpError(422, "lint_errors", "Fix the errors before approving.");
    const row = must(await c.db.from("metaadz_creative_drafts").update({ status: "approved", approved_at: new Date().toISOString(), lint }).eq("id", existing.id).select("*").single(), "approving creative");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /creatives/:id/approve", action: "approve_creative", target: existing.id });
    return row;
  });

  r.add("DELETE", "/creatives/:id", async (c) => {
    const site = await c.site();
    must(await c.db.from("metaadz_creative_drafts").update({ status: "archived" }).eq("id", c.params.id).eq("site_id", site.id), "archiving creative");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "DELETE /creatives/:id", action: "archive_creative", target: c.params.id });
    return { ok: true };
  });

  r.add("POST", "/creatives/seed-copy-kit", async (c) => {
    const site = await c.site();
    if (!(site.brand_profile as BrandProfile).facts?.length) throw new HttpError(422, "no_copy_kit", "This site has no copy kit. Add brand facts in Settings.");
    const n = await seedCopyKit(c.db, site);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /creatives/seed-copy-kit", action: "seed_copy_kit", detail: { n } });
    return { created: n };
  });

  r.add("POST", "/creatives/generate", async (c) => {
    const site = await c.site();
    const angle = reqString(c.body, "angle", 120);
    const count = optInt(c.body, "count", 1, 6) ?? 3;
    const notes = optString(c.body, "notes", 1000) ?? undefined;
    const destinationUrl = optString(c.body, "destination_url", 2000) ?? `https://${site.domain}/`;
    // One of our competitor-tracker angles: add the angle's Ad Library stats (numbers only, no competitor wording).
    let marketBrief: string | undefined;
    if (isCompetitorAngle(angle) && angle !== "other") {
      try {
        const board = await siteScoreboard(c.db, c.userId, site.id, localDate(new Date(), site.timezone));
        const row = board.rows.find((r) => r.angle === angle);
        if (row) marketBrief = angleBrief(row);
      } catch (e) {
        console.error("competitor scoreboard unavailable for drafting", e instanceof Error ? e.message : e);
      }
    }
    const variants = await generateCreatives(site.brand_profile as BrandProfile, { angle, count, notes, destinationUrl, marketBrief });
    const rows = variants.map((v) => ({
      owner_id: c.userId, site_id: site.id, source: "ai", angle: v.angle || angle, headline: v.headline, primary_text: v.primary_text,
      description: v.description || null, call_to_action: v.call_to_action, cta_label: v.cta_label || null, video_brief: v.video_brief || null,
      destination_url: destinationUrl, lint: v.lint,
    }));
    const saved = rows.length ? must(await c.db.from("metaadz_creative_drafts").insert(rows).select("*"), "saving AI drafts") : [];
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /creatives/generate", action: "ai_generate", detail: { angle, count: rows.length, market_brief: !!marketBrief } });
    return saved;
  });

  // ---- Ad drafts --------------------------------------------------------
  const draftFields = (b: AnyObj): AnyObj => {
    const out: AnyObj = {};
    const name = optString(b, "name", 200); if (name) out.name = name;
    const obj = oneOf(b, "objective", ["OUTCOME_SALES", "OUTCOME_LEADS", "OUTCOME_TRAFFIC"] as const); if (obj) out.objective = obj;
    const cid = optString(b, "creative_id", 40); if (cid !== undefined) out.creative_id = cid;
    const ec = optString(b, "existing_campaign_id", 40); if (ec !== undefined) out.existing_campaign_id = ec;
    const es = optString(b, "existing_adset_id", 40); if (es !== undefined) out.existing_adset_id = es;
    const bud = optInt(b, "daily_budget_cents", 100, 100_000_000); if (bud) out.daily_budget_cents = bud;
    const amin = optInt(b, "age_min", 18, 65); if (amin) out.age_min = amin;
    const amax = optInt(b, "age_max", 18, 65); if (amax) out.age_max = amax;
    const pl = oneOf(b, "placements", ["advantage_plus", "facebook_instagram_feeds"] as const); if (pl) out.placements = pl;
    for (const k of ["start_time", "end_time"]) {
      const v = optString(b, k, 40);
      if (v !== undefined) {
        if (v !== null && Number.isNaN(Date.parse(v))) throw new HttpError(400, "invalid_input", `${k} must be an ISO date-time.`);
        out[k] = v;
      }
    }
    if (Array.isArray(b.countries)) {
      out.countries = (b.countries as unknown[]).filter((x): x is string => typeof x === "string" && /^[A-Z]{2}$/.test(x)).slice(0, 50);
    }
    return out;
  };

  r.add("GET", "/ads/drafts", async (c) => {
    const site = await c.site();
    return must(await c.db.from("metaadz_ad_drafts").select("*, creative_drafts:metaadz_creative_drafts(headline, primary_text, image_url, status)").eq("site_id", site.id).order("created_at", { ascending: false }).limit(200), "loading drafts");
  });

  r.add("POST", "/ads/drafts", async (c) => {
    const site = await c.site();
    const f = draftFields(c.body);
    if (!f.name) throw new HttpError(400, "invalid_input", "name is required.");
    if (!f.end_time && site.season_end_date) f.end_time = `${site.season_end_date}T08:00:00Z`;
    const filled = applyPolicyDefaults(f, site.targeting_policy as TargetingPolicy | null);
    const row = must(await c.db.from("metaadz_ad_drafts").insert({ owner_id: c.userId, site_id: site.id, ...filled }).select("*").single(), "saving draft") as AnyObj;
    const validation = await validateDraft(c.db, site, await c.settings(), row);
    const out = must(await c.db.from("metaadz_ad_drafts").update({ validation }).eq("id", row.id).select("*").single(), "saving validation");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /ads/drafts", action: "create_ad_draft", target: row.id });
    return out;
  });

  r.add("PATCH", "/ads/drafts/:id", async (c) => {
    const site = await c.site();
    const existing = must(await c.db.from("metaadz_ad_drafts").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading draft") as AnyObj | null;
    if (!existing) throw new HttpError(404, "not_found", "Draft not found.");
    if (["publishing", "published_paused"].includes(existing.status)) throw new HttpError(409, "locked", "Published drafts can't be edited; change the live objects instead.");
    const f = draftFields(c.body);
    const merged = { ...existing, ...f };
    const validation = await validateDraft(c.db, site, await c.settings(), merged);
    const out = must(await c.db.from("metaadz_ad_drafts").update({ ...f, validation, status: "draft" }).eq("id", existing.id).select("*").single(), "saving draft");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "PATCH /ads/drafts/:id", action: "edit_ad_draft", target: existing.id });
    return out;
  });

  r.add("POST", "/ads/drafts/:id/validate", async (c) => {
    const site = await c.site();
    const d = must(await c.db.from("metaadz_ad_drafts").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading draft") as AnyObj | null;
    if (!d) throw new HttpError(404, "not_found", "Draft not found.");
    const validation = await validateDraft(c.db, site, await c.settings(), d);
    const ok = !validation.some((i) => i.severity === "error");
    return must(await c.db.from("metaadz_ad_drafts").update({ validation, status: ok && d.status === "draft" ? "validated" : d.status }).eq("id", d.id).select("*").single(), "saving validation");
  });

  r.add("POST", "/ads/drafts/:id/publish", async (c) => {
    const site = await c.site();
    const d = must(await c.db.from("metaadz_ad_drafts").select("creative_id").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading draft") as AnyObj | null;
    if (!d) throw new HttpError(404, "not_found", "Draft not found.");
    const creative = d.creative_id ? must(await c.db.from("metaadz_creative_drafts").select("status").eq("id", d.creative_id).maybeSingle(), "loading creative") as AnyObj | null : null;
    if (creative?.status !== "approved") throw new HttpError(422, "creative_not_approved", "Approve the creative before publishing (first-time review).");
    return publishDraft(c.db, site, await c.settings(), c.params.id, c.actor);
  });
}
