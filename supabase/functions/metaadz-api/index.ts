// Authenticated API for the iOS and macOS apps. Base: /functions/v1/metaadz-api
// Every route authenticates the Supabase user, authorizes site ownership, validates input and audits writes.
import { adminClient } from "../_shared/db.ts";
import { optionalEnv } from "../_shared/env.ts";
import { API_CORS, errorResponse, HttpError, json, readJson } from "../_shared/http.ts";
import { type Ctx, Router, settingsLoader, siteLoader } from "./router.ts";
import { registerAutomationRoutes } from "./routes_automation.ts";
import { registerCompetitorRoutes } from "./routes_competitors.ts";
import { registerConnectionRoutes } from "./routes_connections.ts";
import { registerCreativeRoutes } from "./routes_creatives.ts";
import { registerLiveRoutes } from "./routes_live.ts";
import { registerPairingRoutes } from "./routes_pairing.ts";
import { registerReportingRoutes } from "./routes_reporting.ts";
import { registerSiteRoutes } from "./routes_sites.ts";

const router = new Router();
registerSiteRoutes(router);
registerConnectionRoutes(router);
registerReportingRoutes(router);
registerLiveRoutes(router);
registerCreativeRoutes(router);
registerAutomationRoutes(router);
registerCompetitorRoutes(router);
registerPairingRoutes(router);
router.add("GET", "/health", async () => ({ ok: true }), { public: true });

function routePath(url: URL): string {
  const marker = "/metaadz-api";
  const i = url.pathname.indexOf(marker);
  const p = i >= 0 ? url.pathname.slice(i + marker.length) : url.pathname;
  return p === "" ? "/" : p;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: API_CORS });
  try {
    const url = new URL(req.url);
    const hit = router.match(req.method, routePath(url));
    if (!hit) throw new HttpError(404, "no_route", `No route for ${req.method} ${routePath(url)}`);
    const db = adminClient();

    let userId = "";
    if (!hit.route.public) {
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (!token) throw new HttpError(401, "unauthenticated", "Sign in required.");
      const { data, error } = await db.auth.getUser(token);
      if (error || !data.user) throw new HttpError(401, "unauthenticated", "Your session expired. Sign in again.");
      // This Supabase project can be shared with other apps, so MetaAdz can be limited to named accounts.
      // The metaadz_allowed_owners table (also enforced by database triggers) is the source of truth;
      // METAADZ_ALLOWED_EMAILS can add more accounts.
      const { data: owners } = await db.from("metaadz_allowed_owners").select("email");
      const allowed = [
        ...(owners ?? []).map((o: { email: string }) => o.email),
        ...(optionalEnv("METAADZ_ALLOWED_EMAILS") ?? "").split(","),
      ].map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (allowed.length && !allowed.includes((data.user.email ?? "").toLowerCase())) {
        throw new HttpError(403, "not_allowed", "This account isn't enabled for MetaAdz.");
      }
      userId = data.user.id;
    }
    const body = ["POST", "PATCH", "PUT", "DELETE"].includes(req.method) ? await readJson(req) : {};
    const ctx: Ctx = {
      req, url, params: hit.params, db, userId, actor: `user:${userId}`, body,
      site: siteLoader(db, userId, url, body),
      settings: settingsLoader(db, userId),
    };
    const result = await hit.route.handler(ctx);
    return result instanceof Response ? result : json(result);
  } catch (e) {
    return errorResponse(e);
  }
});
