// Finishes "Connect with Facebook": swaps Meta's one-time code for a long-lived token, stores it encrypted,
// and returns the metaadz:// link that sends the browser straight back into the app.
import { audit, type Db, must, type Site } from "./db.ts";
import { env, functionsBaseUrl, optionalEnv } from "./env.ts";
import { metaGet } from "./meta.ts";
import { assetFor, putSecret } from "./secrets.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

export function metaRedirectUri(): string {
  return optionalEnv("METAADZ_META_REDIRECT_URI") ?? `${functionsBaseUrl()}/metaadz-api/connections/meta/callback`;
}

export async function upsertAsset(db: Db, site: Site, provider: "stripe" | "meta", fields: AnyObj): Promise<AnyObj> {
  const existing = await assetFor(db, site.id, provider);
  if (existing) {
    return must(await db.from("metaadz_connected_assets").update(fields).eq("id", existing.id).select("*").single(), "updating connection");
  }
  return must(await db.from("metaadz_connected_assets").insert({ owner_id: site.owner_id, site_id: site.id, provider, ...fields }).select("*").single(), "saving connection");
}

function appLink(status: "ok" | "cancelled" | "failed", extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ status, ...extra });
  return `metaadz://meta-connected?${q.toString()}`;
}

/** Returns the metaadz:// link to send the browser to. Never throws. */
export async function finishMetaOAuth(db: Db, url: URL): Promise<string> {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!state) return appLink("failed", { message: "Missing state. Start again from the app." });
  try {
    const st = must(await db.from("metaadz_oauth_states").delete().eq("state", state).select("*").maybeSingle(), "loading login state") as AnyObj | null;
    if (!st || Date.parse(st.expires_at) < Date.now()) return appLink("failed", { message: "That login expired. Start again from the app." });
    if (!code) return appLink("cancelled", { message: url.searchParams.get("error_description") ?? "No permissions were granted." });
    const site = must(await db.from("metaadz_sites").select("*").eq("id", st.site_id).eq("owner_id", st.owner_id).single(), "loading site") as Site;
    const short = await metaGet<AnyObj>("oauth/access_token", "", {
      client_id: env("METAADZ_META_APP_ID"), client_secret: env("METAADZ_META_APP_SECRET"), redirect_uri: metaRedirectUri(), code,
    });
    const long = await metaGet<AnyObj>("oauth/access_token", "", {
      grant_type: "fb_exchange_token", client_id: env("METAADZ_META_APP_ID"), client_secret: env("METAADZ_META_APP_SECRET"), fb_exchange_token: short.access_token,
    });
    const token = long.access_token ?? short.access_token;
    const perms = await metaGet<AnyObj>("me/permissions", token);
    const granted = (perms.data ?? []).filter((p: AnyObj) => p.status === "granted").map((p: AnyObj) => p.permission);
    const existing = await assetFor(db, site.id, "meta");
    // Reconnecting keeps the chosen ad account, Pixel and Page, so ads keep running without re-picking them.
    const keepsAssets = !!(existing?.ad_account_id && existing?.page_id);
    const asset = await upsertAsset(db, site, "meta", {
      status: keepsAssets ? "connected" : "pending",
      status_detail: keepsAssets ? null : "Choose the ad account, Pixel and Page",
      scopes: granted,
      token_expires_at: long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : null,
    });
    await putSecret(db, asset.id, "meta_access_token", token);
    await audit(db, { owner_id: st.owner_id, site_id: site.id, actor: `user:${st.owner_id}`, route: "GET /connections/meta/callback", action: "connect_meta_oauth", detail: { scopes: granted } });
    return appLink("ok", { site_id: site.id, ready: keepsAssets ? "1" : "0" });
  } catch (e) {
    console.error("meta oauth", e);
    return appLink("failed", { message: e instanceof Error ? e.message : "Unknown error" });
  }
}

export function redirectTo(link: string): Response {
  return new Response(null, { status: 302, headers: { Location: link, "Cache-Control": "no-store" } });
}
