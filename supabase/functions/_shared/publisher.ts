// Publishes an ad draft to Meta. Every object is created PAUSED; activation is a separate,
// explicitly approved step.
import { validateAdDraft } from "./core/adValidation.ts";
import { type BrandProfile, lintCreative } from "./core/creativeLint.ts";
import { bytesToBase64 } from "./core/crypto.ts";
import { URL_TAGS } from "./core/metaMapping.ts";
import type { TargetingPolicy } from "./core/targeting.ts";
import { audit, type Db, must, type OwnerSettings, type Site } from "./db.ts";
import { HttpError } from "./http.ts";
import { MetaApiError, metaErrorToHttp, metaPost } from "./meta.ts";
import { metaCreds } from "./metaSync.ts";
import { assetFor } from "./secrets.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

const OPTIMIZATION: Record<string, { goal: string; event?: string }> = {
  OUTCOME_SALES: { goal: "OFFSITE_CONVERSIONS", event: "PURCHASE" },
  OUTCOME_LEADS: { goal: "OFFSITE_CONVERSIONS", event: "LEAD" },
  OUTCOME_TRAFFIC: { goal: "LANDING_PAGE_VIEWS" },
};

export async function validateDraft(db: Db, site: Site, settings: OwnerSettings, draft: AnyObj): Promise<AnyObj[]> {
  let creativeIssues = null;
  if (draft.creative_id) {
    const c = must(await db.from("metaadz_creative_drafts").select("*").eq("id", draft.creative_id).eq("site_id", site.id).maybeSingle(), "loading creative") as AnyObj | null;
    if (c) creativeIssues = lintCreative(c as never, site.brand_profile as BrandProfile);
  }
  const meta = await assetFor(db, site.id, "meta");
  return validateAdDraft(draft as never, creativeIssues, {
    ad_account_id: meta?.ad_account_id, pixel_id: meta?.pixel_id, page_id: meta?.page_id, meta_status: meta?.status,
  }, { maxDailyBudgetCents: settings.account_daily_budget_cap_cents, policy: site.targeting_policy as TargetingPolicy | null });
}

async function uploadImage(token: string, act: string, imageUrl: string): Promise<string> {
  const res = await fetch(imageUrl);
  if (!res.ok) throw new HttpError(400, "image_fetch_failed", `Couldn't download the image (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > 30 * 1024 * 1024) throw new HttpError(400, "image_too_large", "Image is larger than 30 MB.");
  const out = await metaPost<AnyObj>(`${act}/adimages`, token, { bytes: bytesToBase64(bytes) });
  const first = Object.values(out.images ?? {})[0] as AnyObj | undefined;
  if (!first?.hash) throw new HttpError(502, "image_upload_failed", "Meta didn't return an image hash.");
  return first.hash;
}

export async function publishDraft(db: Db, site: Site, settings: OwnerSettings, draftId: string, actor: string): Promise<AnyObj> {
  if (settings.kill_switch) throw new HttpError(409, "kill_switch", "Kill switch is on. Turn it off in Settings to publish.");
  const draft = must(await db.from("metaadz_ad_drafts").select("*").eq("id", draftId).eq("site_id", site.id).maybeSingle(), "loading draft") as AnyObj | null;
  if (!draft) throw new HttpError(404, "draft_not_found", "Draft not found.");
  if (draft.status === "published_paused" && draft.meta_ad_id) throw new HttpError(409, "already_published", "This draft is already published.");
  if (draft.status === "publishing") throw new HttpError(409, "publishing", "This draft is already being published.");

  const issues = await validateDraft(db, site, settings, draft);
  if (issues.some((i) => i.severity === "error")) {
    must(await db.from("metaadz_ad_drafts").update({ validation: issues, status: "draft" }).eq("id", draftId), "saving validation");
    throw new HttpError(422, "validation_failed", issues.filter((i) => i.severity === "error").map((i) => i.message).join(" "));
  }
  const creative = must(await db.from("metaadz_creative_drafts").select("*").eq("id", draft.creative_id).single(), "loading creative") as AnyObj;
  const creds = await metaCreds(db, site.id);
  if (!creds) throw new HttpError(409, "meta_not_connected", "Connect Meta first.");
  if (!creds.pageId) throw new HttpError(409, "meta_no_page", "Select a Facebook Page in Settings.");

  // Claim the draft (prevents double publish).
  const claim = must(await db.from("metaadz_ad_drafts").update({ status: "publishing", validation: issues, publish_error: null }).eq("id", draftId).in("status", ["draft", "validated", "failed", "published_paused"]).select("id"), "claiming draft") as AnyObj[];
  if (claim.length === 0) throw new HttpError(409, "publishing", "This draft is already being published.");

  const act = creds.adAccountId;
  const ids: AnyObj = {
    meta_campaign_id: draft.meta_campaign_id ?? draft.existing_campaign_id ?? null,
    meta_adset_id: draft.meta_adset_id ?? draft.existing_adset_id ?? null,
    meta_creative_id: draft.meta_creative_id ?? null,
    meta_ad_id: null,
  };
  const save = async (patch: AnyObj) => {
    Object.assign(ids, patch);
    await db.from("metaadz_ad_drafts").update(patch).eq("id", draftId);
  };
  try {
    if (!ids.meta_campaign_id) {
      const c = await metaPost<AnyObj>(`${act}/campaigns`, creds.token, {
        name: draft.name,
        objective: draft.objective,
        status: "PAUSED",
        special_ad_categories: [],
        is_adset_budget_sharing_enabled: false,
      });
      await save({ meta_campaign_id: c.id });
    }
    if (!ids.meta_adset_id) {
      const opt = OPTIMIZATION[draft.objective] ?? OPTIMIZATION.OUTCOME_SALES;
      const targeting: AnyObj = {
        geo_locations: { countries: draft.countries },
        age_min: draft.age_min,
        age_max: draft.age_max,
        targeting_automation: { advantage_audience: 0 },
      };
      if (draft.placements === "facebook_instagram_feeds") {
        targeting.publisher_platforms = ["facebook", "instagram"];
        targeting.facebook_positions = ["feed"];
        targeting.instagram_positions = ["stream"];
      }
      const s = await metaPost<AnyObj>(`${act}/adsets`, creds.token, {
        name: `${draft.name} - ad set`,
        campaign_id: ids.meta_campaign_id,
        daily_budget: draft.daily_budget_cents,
        billing_event: "IMPRESSIONS",
        optimization_goal: opt.goal,
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        promoted_object: opt.event && creds.pixelId ? { pixel_id: creds.pixelId, custom_event_type: opt.event } : undefined,
        targeting,
        start_time: draft.start_time ?? undefined,
        end_time: draft.end_time ?? undefined,
        status: "PAUSED",
      });
      await save({ meta_adset_id: s.id });
    }
    if (!ids.meta_creative_id) {
      const imageHash = creative.image_url ? await uploadImage(creds.token, act, creative.image_url) : undefined;
      const linkData: AnyObj = {
        link: creative.destination_url,
        message: creative.primary_text,
        name: creative.headline,
        description: creative.description ?? undefined,
        call_to_action: { type: creative.call_to_action, value: { link: creative.destination_url } },
      };
      if (imageHash) linkData.image_hash = imageHash;
      const storySpec: AnyObj = { page_id: creds.pageId, link_data: linkData };
      if (creds.instagramId) storySpec.instagram_user_id = creds.instagramId;
      const cr = await metaPost<AnyObj>(`${act}/adcreatives`, creds.token, {
        name: `${draft.name} - creative`,
        object_story_spec: storySpec,
        url_tags: URL_TAGS,
      });
      await save({ meta_creative_id: cr.id });
    }
    const ad = await metaPost<AnyObj>(`${act}/ads`, creds.token, {
      name: `${draft.name} - ${creative.headline}`.slice(0, 250),
      adset_id: ids.meta_adset_id,
      creative: { creative_id: ids.meta_creative_id },
      status: "PAUSED",
    });
    if (!ad?.id) throw new MetaApiError(502, { error: { message: `Meta didn't return the new ad: ${JSON.stringify(ad).slice(0, 300)}` } });
    const publishedAt = new Date().toISOString();
    must(await db.from("metaadz_ad_drafts").update({ meta_ad_id: ad.id, status: "published_paused", published_at: publishedAt }).eq("id", draftId), "saving publish result");
    // Record the new objects so they show up before the next object sync.
    const base = { owner_id: site.owner_id, site_id: site.id, ad_account_id: act, created_by_app: true, last_seen_at: publishedAt };
    await db.from("metaadz_meta_objects").upsert([
      { ...base, level: "campaign", meta_id: ids.meta_campaign_id, campaign_meta_id: ids.meta_campaign_id, name: draft.name, status: "PAUSED", effective_status: "PAUSED", objective: draft.objective },
      { ...base, level: "adset", meta_id: ids.meta_adset_id, parent_meta_id: ids.meta_campaign_id, campaign_meta_id: ids.meta_campaign_id, name: `${draft.name} - ad set`, status: "PAUSED", effective_status: "PAUSED", daily_budget_cents: draft.daily_budget_cents },
      {
        ...base, level: "ad", meta_id: ad.id, parent_meta_id: ids.meta_adset_id, campaign_meta_id: ids.meta_campaign_id, name: `${draft.name} - ${creative.headline}`, status: "PAUSED", effective_status: "PAUSED",
        creative: { title: creative.headline, body: creative.primary_text, description: creative.description, link_url: creative.destination_url, image_url: creative.image_url, call_to_action: creative.call_to_action, url_tags: URL_TAGS },
      },
    ], { onConflict: "ad_account_id,meta_id", ignoreDuplicates: false });
    await audit(db, { owner_id: site.owner_id, site_id: site.id, actor, route: "POST /ads/drafts/:id/publish", action: "publish_paused", target: ad.id, detail: ids });
    return { ...ids, meta_ad_id: ad.id, status: "published_paused" };
  } catch (e) {
    const msg = e instanceof MetaApiError || e instanceof HttpError ? e.message : "Publish failed";
    await db.from("metaadz_ad_drafts").update({ status: "failed", publish_error: msg }).eq("id", draftId);
    await audit(db, { owner_id: site.owner_id, site_id: site.id, actor, route: "POST /ads/drafts/:id/publish", action: "publish_failed", target: draftId, detail: { error: msg, partial_ids: ids } });
    throw e instanceof HttpError ? e : metaErrorToHttp(e);
  }
}

/** Applies a status or budget change to a Meta object and mirrors it locally. */
export async function applyObjectChange(
  db: Db,
  site: Site,
  metaId: string,
  change: { status?: "ACTIVE" | "PAUSED"; daily_budget_cents?: number },
): Promise<AnyObj> {
  const creds = await metaCreds(db, site.id);
  if (!creds) throw new HttpError(409, "meta_not_connected", "Connect Meta first.");
  const obj = must(await db.from("metaadz_meta_objects").select("*").eq("site_id", site.id).eq("meta_id", metaId).maybeSingle(), "loading object") as AnyObj | null;
  if (!obj) throw new HttpError(404, "object_not_found", "Campaign, ad set or ad not found. Try syncing.");
  const params: AnyObj = {};
  if (change.status) params.status = change.status;
  if (change.daily_budget_cents !== undefined) {
    if (obj.level === "ad") throw new HttpError(400, "invalid_input", "Ads don't have budgets; change the ad set.");
    params.daily_budget = change.daily_budget_cents;
  }
  try {
    await metaPost(metaId, creds.token, params);
  } catch (e) {
    throw metaErrorToHttp(e);
  }
  const patch: AnyObj = { last_seen_at: new Date().toISOString() };
  if (change.status) {
    patch.status = change.status;
    patch.effective_status = change.status;
  }
  if (change.daily_budget_cents !== undefined) patch.daily_budget_cents = change.daily_budget_cents;
  await db.from("metaadz_meta_objects").update(patch).eq("id", obj.id);
  return { before: { status: obj.status, daily_budget_cents: obj.daily_budget_cents }, after: { ...change } };
}
