// Authenticated API for the iOS and macOS apps. Base: /functions/v1/api
// Every route authenticates the Supabase user, authorizes site ownership, validates input and audits writes.
import { adminClient } from "../_shared/db.ts";
import { API_CORS, errorResponse, HttpError, json, readJson } from "../_shared/http.ts";
import { type Ctx, Router, settingsLoader, siteLoader } from "./router.ts";
import { registerAutomationRoutes } from "./routes_automation.ts";
import { registerConnectionRoutes } from "./routes_connections.ts";
import { registerCreativeRoutes } from "./routes_creatives.ts";
import { registerReportingRoutes } from "./routes_reporting.ts";
import { registerSiteRoutes } from "./routes_sites.ts";

const router = new Router();
registerSiteRoutes(router);
registerConnectionRoutes(router);
registerReportingRoutes(router);
registerCreativeRoutes(router);
registerAutomationRoutes(router);
router.add("GET", "/health", async () => ({ ok: true }), { public: true });

function routePath(url: URL): string {
  const i = url.pathname.indexOf("/api");
  const p = i >= 0 ? url.pathname.slice(i + 4) : url.pathname;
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
