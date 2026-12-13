// POST /functions/v1/metaadz-cron  (x-cron-secret header).
// Body: { jobs: ["capi_retry","insights","objects","automation","retention","competitors"] }
// "competitors" (Ad Library sync of active competitors not synced for 20 h) is part of the nightly set:
// it runs when listed explicitly or alongside the nightly "objects" job.
import { sendMetaEvents } from "../_shared/capiSender.ts";
import { evaluateSite } from "../_shared/automationRunner.ts";
import { adminClient, must, type Site } from "../_shared/db.ts";
import { serverSecret } from "../_shared/env.ts";
import { timingSafeEqual } from "../_shared/core/crypto.ts";
import { syncInsights, syncObjects } from "../_shared/metaSync.ts";
import { syncStaleCompetitors } from "../_shared/competitorSync.ts";

Deno.serve(async (req) => {
  const secret = req.headers.get("x-cron-secret") ?? "";
  if (req.method !== "POST" || !timingSafeEqual(secret, await serverSecret("cron_secret"))) return new Response("forbidden", { status: 403 });
  const body = await req.json().catch(() => ({}));
  const jobs: string[] = Array.isArray(body.jobs) ? body.jobs : ["capi_retry", "insights", "automation"];
  const db = adminClient();
  const sites = must(await db.from("metaadz_sites").select("*"), "loading sites") as Site[];
  const report: Record<string, unknown> = {};

  if (jobs.includes("capi_retry")) report.capi = await sendMetaEvents(db, { limit: 200 });
  for (const site of sites) {
    const r: Record<string, unknown> = {};
    try {
      if (jobs.includes("objects")) r.objects = await syncObjects(db, site);
      if (jobs.includes("insights")) r.insights = await syncInsights(db, site);
      if (jobs.includes("automation")) {
        const ev = await evaluateSite(db, site);
        r.automation = { created: ev.created.length, blocked: ev.blocked };
      }
    } catch (e) {
      r.error = e instanceof Error ? e.message : String(e);
    }
    report[site.domain] = r;
  }
  if (jobs.includes("competitors") || jobs.includes("objects")) {
    try {
      report.competitors = await syncStaleCompetitors(db);
    } catch (e) {
      report.competitors = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (jobs.includes("retention")) {
    const { data } = await db.rpc("metaadz_purge_expired_attribution");
    report.retention_purged = data;
  }
  return new Response(JSON.stringify(report), { headers: { "Content-Type": "application/json" } });
});
