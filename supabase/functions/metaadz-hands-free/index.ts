// POST /functions/v1/metaadz-hands-free  (x-cron-secret header). Runs Hands-free for every site.
import { adminClient, must, type Site } from "../_shared/db.ts";
import { serverSecret } from "../_shared/env.ts";
import { timingSafeEqual } from "../_shared/core/crypto.ts";
import { runHandsFree } from "../_shared/handsFree.ts";

Deno.serve(async (req) => {
  const secret = req.headers.get("x-cron-secret") ?? "";
  if (req.method !== "POST" || !timingSafeEqual(secret, await serverSecret("cron_secret"))) return new Response("forbidden", { status: 403 });
  const db = adminClient();
  const sites = must(await db.from("metaadz_sites").select("*"), "loading sites") as Site[];
  const report: Record<string, unknown> = {};
  for (const site of sites) {
    try {
      report[site.domain] = await runHandsFree(db, site);
    } catch (e) {
      report[site.domain] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return new Response(JSON.stringify(report), { headers: { "Content-Type": "application/json" } });
});
