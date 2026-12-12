// Insights + ad object sync from the Meta Marketing API into Postgres.
import { localDate } from "./core/hourly.ts";
import { chunkDateRange, HOURLY_BREAKDOWN, HOURLY_INSIGHTS_FIELDS, INSIGHTS_FIELDS, normalizeHourlyInsightsRow, normalizeInsightsRow } from "./core/metaMapping.ts";
import { type Db, must, raiseAlert, type Site } from "./db.ts";
import { MetaApiError, metaGet, metaGetAll, metaPost } from "./meta.ts";
import { assetFor, getSecret } from "./secrets.ts";

export async function metaCreds(db: Db, siteId: string): Promise<{ assetId: string; token: string; adAccountId: string; pixelId: string | null; pageId: string | null; instagramId: string | null } | null> {
  const asset = await assetFor(db, siteId, "meta");
  if (!asset || asset.status === "revoked" || !asset.ad_account_id) return null;
  const token = await getSecret(db, asset.id, "meta_access_token");
  if (!token) return null;
  return { assetId: asset.id, token, adAccountId: asset.ad_account_id, pixelId: asset.pixel_id, pageId: asset.page_id, instagramId: asset.instagram_actor_id };
}

async function startRun(db: Db, site: Site, kind: string): Promise<string> {
  const r = must(await db.from("metaadz_sync_runs").insert({ owner_id: site.owner_id, site_id: site.id, kind }).select("id").single(), "starting sync") as { id: string };
  return r.id;
}

async function finishRun(db: Db, id: string, status: "ok" | "partial" | "error", rows: number, detail?: string): Promise<void> {
  await db.from("metaadz_sync_runs").update({ status, rows_written: rows, detail: detail ?? null, finished_at: new Date().toISOString() }).eq("id", id);
}

async function handleMetaFailure(db: Db, site: Site, assetId: string, e: unknown): Promise<string> {
  if (e instanceof MetaApiError && e.authFailed) {
    await db.from("metaadz_connected_assets").update({ status: "error", status_detail: "Access token expired or revoked" }).eq("id", assetId);
    await raiseAlert(db, {
      owner_id: site.owner_id, site_id: site.id, severity: "critical", kind: "meta_auth",
      title: "Meta connection expired", body: "Reconnect Meta in Settings. Reporting and automation are paused until then.",
      dedupe_key: `meta_auth:${site.id}`,
    });
  }
  return e instanceof Error ? e.message : String(e);
}

// deno-lint-ignore no-explicit-any
async function fetchInsightsSync(token: string, act: string, since: string, until: string): Promise<any[]> {
  return metaGetAll(`${act}/insights`, token, {
    level: "ad",
    time_increment: 1,
    fields: INSIGHTS_FIELDS,
    time_range: { since, until },
    use_unified_attribution_setting: true,
    limit: 500,
  });
}

/** Async report run for long ranges (Meta recommends async for large queries). */
// deno-lint-ignore no-explicit-any
async function fetchInsightsAsync(token: string, act: string, since: string, until: string): Promise<any[]> {
  const run = await metaPost<{ report_run_id: string }>(`${act}/insights`, token, {
    level: "ad",
    time_increment: 1,
    fields: INSIGHTS_FIELDS,
    time_range: { since, until },
    use_unified_attribution_setting: true,
  });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const st = await metaGet<{ async_status: string; async_percent_completion: number }>(run.report_run_id, token, { fields: "async_status,async_percent_completion" });
    if (st.async_status === "Job Completed") return metaGetAll(`${run.report_run_id}/insights`, token, { limit: 500 });
    if (st.async_status === "Job Failed" || st.async_status === "Job Skipped") throw new Error(`Insights report ${st.async_status}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Insights report did not finish in time; it will be retried on the next sync.");
}

/** Hourly spend for yesterday + today (in the site timezone, which we assume matches the ad account's;
 *  see core/hourly.ts). Upserts into metaadz_insights_hourly and returns the number of rows written. */
async function syncHourlyInsights(db: Db, site: Site, creds: { token: string; adAccountId: string }): Promise<number> {
  const now = new Date();
  const since = localDate(now, site.timezone, -1);
  const until = localDate(now, site.timezone, 0);
  const raw = await metaGetAll<unknown>(`${creds.adAccountId}/insights`, creds.token, {
    level: "ad",
    time_increment: 1,
    breakdowns: HOURLY_BREAKDOWN,
    fields: HOURLY_INSIGHTS_FIELDS,
    time_range: { since, until },
    use_unified_attribution_setting: true,
    limit: 500,
  });
  const fetchedAt = new Date().toISOString();
  const records = raw
    .map((r) => normalizeHourlyInsightsRow(r, site.currency))
    .filter((n): n is NonNullable<typeof n> => n !== null)
    .map((n) => ({ ...n, owner_id: site.owner_id, site_id: site.id, ad_account_id: creds.adAccountId, fetched_at: fetchedAt }));
  for (let i = 0; i < records.length; i += 500) {
    must(await db.from("metaadz_insights_hourly").upsert(records.slice(i, i + 500), { onConflict: "ad_account_id,ad_id,date,hour" }), "saving hourly insights");
  }
  return records.length;
}

export async function syncInsights(db: Db, site: Site, opts: { since?: string; until?: string } = {}): Promise<{ rows: number; status: string; detail?: string; hourly_rows?: number }> {
  const creds = await metaCreds(db, site.id);
  if (!creds) return { rows: 0, status: "skipped", detail: "Meta not connected" };
  const runId = await startRun(db, site, "insights");
  const today = new Date().toISOString().slice(0, 10);
  const until = opts.until ?? today;
  const since = opts.since ?? new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  let rows = 0;
  try {
    for (const chunk of chunkDateRange(since, until, 30)) {
      const spanDays = (Date.parse(chunk.until) - Date.parse(chunk.since)) / 86_400_000 + 1;
      const raw = spanDays > 14
        ? await fetchInsightsAsync(creds.token, creds.adAccountId, chunk.since, chunk.until)
        : await fetchInsightsSync(creds.token, creds.adAccountId, chunk.since, chunk.until);
      const fetchedAt = new Date().toISOString();
      const records = raw.map((r) => {
        const n = normalizeInsightsRow(r, site.currency);
        return { ...n, owner_id: site.owner_id, site_id: site.id, ad_account_id: creds.adAccountId, attribution_setting: site.attribution_window, fetched_at: fetchedAt };
      });
      for (let i = 0; i < records.length; i += 500) {
        must(await db.from("metaadz_insights_daily").upsert(records.slice(i, i + 500), { onConflict: "ad_account_id,ad_id,date" }), "saving insights");
      }
      rows += records.length;
    }
    // Hourly view is best-effort: a failure here is recorded on the run but never fails the daily sync.
    let hourlyRows = 0;
    let hourlyDetail: string | undefined;
    try {
      hourlyRows = await syncHourlyInsights(db, site, creds);
    } catch (e) {
      hourlyDetail = `Hourly insights failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
      console.error("hourly insights sync failed", site.id, hourlyDetail);
    }
    await finishRun(db, runId, "ok", rows, hourlyDetail);
    await db.from("metaadz_connected_assets").update({ last_verified_at: new Date().toISOString(), status: "connected", status_detail: null }).eq("id", creds.assetId);
    return { rows, status: "ok", hourly_rows: hourlyRows, ...(hourlyDetail ? { detail: hourlyDetail } : {}) };
  } catch (e) {
    const detail = await handleMetaFailure(db, site, creds.assetId, e);
    await finishRun(db, runId, rows > 0 ? "partial" : "error", rows, detail);
    return { rows, status: "error", detail };
  }
}

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

export async function syncObjects(db: Db, site: Site): Promise<{ rows: number; status: string; detail?: string }> {
  const creds = await metaCreds(db, site.id);
  if (!creds) return { rows: 0, status: "skipped", detail: "Meta not connected" };
  const runId = await startRun(db, site, "objects");
  const act = creds.adAccountId;
  try {
    const now = new Date().toISOString();
    const base = { owner_id: site.owner_id, site_id: site.id, ad_account_id: act, last_seen_at: now };
    const campaigns = await metaGetAll<AnyObj>(`${act}/campaigns`, creds.token, {
      fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget", limit: 200,
    });
    const adsets = await metaGetAll<AnyObj>(`${act}/adsets`, creds.token, {
      fields: "id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget", limit: 200,
    });
    const ads = await metaGetAll<AnyObj>(`${act}/ads`, creds.token, {
      fields: "id,name,status,effective_status,adset_id,campaign_id,creative{id,title,body,image_url,thumbnail_url,call_to_action_type,url_tags,object_story_spec}",
      limit: 200,
    });
    const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));
    const records = [
      ...campaigns.map((c) => ({ ...base, level: "campaign", meta_id: c.id, parent_meta_id: null, campaign_meta_id: c.id, name: c.name, status: c.status, effective_status: c.effective_status, objective: c.objective, daily_budget_cents: num(c.daily_budget), lifetime_budget_cents: num(c.lifetime_budget) })),
      ...adsets.map((s) => ({ ...base, level: "adset", meta_id: s.id, parent_meta_id: s.campaign_id, campaign_meta_id: s.campaign_id, name: s.name, status: s.status, effective_status: s.effective_status, objective: null, daily_budget_cents: num(s.daily_budget), lifetime_budget_cents: num(s.lifetime_budget) })),
      ...ads.map((a) => {
        const cr = a.creative ?? {};
        const link = cr.object_story_spec?.link_data ?? {};
        return {
          ...base, level: "ad", meta_id: a.id, parent_meta_id: a.adset_id, campaign_meta_id: a.campaign_id, name: a.name, status: a.status,
          effective_status: a.effective_status, objective: null, daily_budget_cents: null, lifetime_budget_cents: null,
          creative: {
            id: cr.id ?? null,
            title: cr.title ?? link.name ?? null,
            body: cr.body ?? link.message ?? null,
            description: link.description ?? null,
            link_url: link.link ?? null,
            image_url: cr.image_url ?? null,
            thumbnail_url: cr.thumbnail_url ?? null,
            call_to_action: cr.call_to_action_type ?? link.call_to_action?.type ?? null,
            url_tags: cr.url_tags ?? null,
          },
        };
      }),
    ];
    for (let i = 0; i < records.length; i += 500) {
      must(await db.from("metaadz_meta_objects").upsert(records.slice(i, i + 500), { onConflict: "ad_account_id,meta_id" }), "saving ad objects");
    }
    await finishRun(db, runId, "ok", records.length);
    return { rows: records.length, status: "ok" };
  } catch (e) {
    const detail = await handleMetaFailure(db, site, creds.assetId, e);
    await finishRun(db, runId, "error", 0, detail);
    return { rows: 0, status: "error", detail };
  }
}
