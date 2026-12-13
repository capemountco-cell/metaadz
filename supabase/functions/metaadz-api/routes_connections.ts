// Stripe + Meta connections. Secrets are encrypted at rest and never returned to clients.
import { normalizeAdAccountId } from "../_shared/core/metaMapping.ts";
import { randomToken } from "../_shared/core/crypto.ts";
import { audit, type Db, must, type Site } from "../_shared/db.ts";
import { env, functionsBaseUrl, optionalEnv } from "../_shared/env.ts";
import { HttpError, optString, reqString } from "../_shared/http.ts";
import { graphVersion, metaErrorToHttp, metaGet, metaGetAll } from "../_shared/meta.ts";
import { assetFor, getSecret, putSecret } from "../_shared/secrets.ts";
import type { Router } from "./router.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

export const STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "invoice.paid",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
];

const META_SCOPES = ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement"];

async function upsertAsset(db: Db, site: Site, provider: "stripe" | "meta", fields: AnyObj): Promise<AnyObj> {
  const existing = await assetFor(db, site.id, provider);
  if (existing) {
    return must(await db.from("metaadz_connected_assets").update(fields).eq("id", existing.id).select("*").single(), "updating connection");
  }
  return must(await db.from("metaadz_connected_assets").insert({ owner_id: site.owner_id, site_id: site.id, provider, ...fields }).select("*").single(), "saving connection");
}

async function stripeGet(path: string, key: string): Promise<{ ok: boolean; status: number; body: AnyObj }> {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${key}` } });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

async function verifyStripeKey(key: string): Promise<{ accountId: string | null; name: string | null; livemode: boolean }> {
  const acct = await stripeGet("account", key);
  if (acct.ok) return { accountId: acct.body.id ?? null, name: acct.body.settings?.dashboard?.display_name ?? acct.body.business_profile?.name ?? null, livemode: key.includes("_live_") };
  // Restricted keys may not have Account read; Checkout Sessions read is all we need.
  const cs = await stripeGet("checkout/sessions?limit=1", key);
  if (cs.ok) return { accountId: null, name: null, livemode: key.includes("_live_") };
  throw new HttpError(422, "stripe_key_rejected", `Stripe rejected the key: ${cs.body?.error?.message ?? cs.status}`);
}

function webhookUrl(site: Site): string {
  return `${functionsBaseUrl()}/metaadz-stripe-webhook?site=${site.id}`;
}

function metaRedirectUri(): string {
  return optionalEnv("METAADZ_META_REDIRECT_URI") ?? `${functionsBaseUrl()}/metaadz-api/connections/meta/callback`;
}

function htmlPage(title: string, message: string, deepLink?: string): Response {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]!));
  const body = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px -apple-system,system-ui,sans-serif;background:#f6f7f9;color:#0f1f3d;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border-radius:14px;padding:32px;max-width:420px;box-shadow:0 2px 12px rgba(15,31,61,.08)}a{color:#1f5eff}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(message)}</p>${deepLink ? `<p><a href="${esc(deepLink)}">Return to MetaAdz</a></p><script>location.href=${JSON.stringify(deepLink)}</script>` : ""}</main></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export function registerConnectionRoutes(r: Router): void {
  r.add("GET", "/connections", async (c) => {
    const site = await c.site();
    const rows = must(await c.db.from("metaadz_connected_assets").select("id, site_id, provider, business_id, ad_account_id, pixel_id, page_id, instagram_actor_id, stripe_account_id, display_name, scopes, status, status_detail, token_expires_at, connected_at, last_verified_at").eq("site_id", site.id), "loading connections") as AnyObj[];
    const lastWebhook = must(await c.db.from("metaadz_stripe_events").select("type, received_at, status, error").eq("site_id", site.id).order("received_at", { ascending: false }).limit(1).maybeSingle(), "loading webhook status");
    return {
      connections: rows,
      stripe_webhook: { url: webhookUrl(site), events: STRIPE_WEBHOOK_EVENTS, last_event: lastWebhook },
      tracker: { site_key: site.public_key, endpoint: `${functionsBaseUrl()}/metaadz-track` },
      graph_api_version: graphVersion(),
    };
  });

  // ---- Stripe ----------------------------------------------------------
  r.add("POST", "/connections/stripe", async (c) => {
    const site = await c.site();
    const webhookSecret = reqString(c.body, "webhook_secret", 200);
    if (!webhookSecret.startsWith("whsec_")) throw new HttpError(400, "invalid_input", "Webhook signing secret should start with whsec_.");
    const key = optString(c.body, "secret_key", 300);
    if (key && !/^(rk|sk)_(live|test)_/.test(key)) throw new HttpError(400, "invalid_input", "Use a restricted key (rk_...) or secret key (sk_...).");
    const info = key ? await verifyStripeKey(key) : { accountId: null, name: null, livemode: false };
    const asset = await upsertAsset(c.db, site, "stripe", {
      stripe_account_id: info.accountId, display_name: info.name ?? "Stripe", status: "connected", status_detail: null,
      last_verified_at: new Date().toISOString(), scopes: key ? [key.startsWith("rk_") ? "restricted_key" : "secret_key"] : ["webhook_only"],
    });
    await putSecret(c.db, asset.id, "stripe_webhook_secret", webhookSecret);
    if (key) await putSecret(c.db, asset.id, "stripe_secret_key", key);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /connections/stripe", action: "connect_stripe", target: info.accountId });
    return { connected: true, webhook_url: webhookUrl(site), events: STRIPE_WEBHOOK_EVENTS, livemode: info.livemode };
  });

  r.add("POST", "/connections/stripe/test", async (c) => {
    const site = await c.site();
    const asset = await assetFor(c.db, site.id, "stripe");
    if (!asset) throw new HttpError(404, "not_connected", "Stripe isn't connected for this site.");
    const key = await getSecret(c.db, asset.id, "stripe_secret_key");
    const keyCheck = key ? await verifyStripeKey(key).then(() => "ok", (e) => (e instanceof Error ? e.message : "failed")) : "no key stored (webhook-only)";
    const recent = must(await c.db.from("metaadz_stripe_events").select("type, status, error, received_at").eq("site_id", site.id).order("received_at", { ascending: false }).limit(10), "loading events");
    await c.db.from("metaadz_connected_assets").update({ last_verified_at: new Date().toISOString() }).eq("id", asset.id);
    return { key_check: keyCheck, webhook_url: webhookUrl(site), recent_events: recent };
  });

  // ---- Meta: OAuth (Facebook Login for Business) ----------------------
  r.add("GET", "/connections/meta/start", async (c) => {
    const site = await c.site();
    const state = randomToken(24);
    must(await c.db.from("metaadz_oauth_states").insert({ state, owner_id: c.userId, site_id: site.id }), "saving login state");
    const u = new URL(`https://www.facebook.com/${graphVersion()}/dialog/oauth`);
    u.searchParams.set("client_id", env("METAADZ_META_APP_ID"));
    u.searchParams.set("redirect_uri", metaRedirectUri());
    u.searchParams.set("state", state);
    u.searchParams.set("response_type", "code");
    const configId = optionalEnv("METAADZ_META_LOGIN_CONFIG_ID");
    if (configId) u.searchParams.set("config_id", configId);
    else u.searchParams.set("scope", META_SCOPES.join(","));
    return { url: u.toString() };
  });

  // Meta redirects the browser here. Authenticated by the single-use state, not a JWT.
  r.add("GET", "/connections/meta/callback", async (c) => {
    const code = c.url.searchParams.get("code");
    const state = c.url.searchParams.get("state");
    if (!state) return htmlPage("Meta connection failed", "Missing state. Start again from the app.");
    const st = must(await c.db.from("metaadz_oauth_states").delete().eq("state", state).select("*").maybeSingle(), "loading login state") as AnyObj | null;
    if (!st || Date.parse(st.expires_at) < Date.now()) return htmlPage("Meta connection expired", "That link expired. Start again from the app.");
    if (!code) return htmlPage("Meta connection cancelled", c.url.searchParams.get("error_description") ?? "No permissions were granted.", `metaadz://meta-connected?status=cancelled`);
    const site = must(await c.db.from("metaadz_sites").select("*").eq("id", st.site_id).eq("owner_id", st.owner_id).single(), "loading site") as Site;
    try {
      const short = await metaGet<AnyObj>("oauth/access_token", "", {
        client_id: env("METAADZ_META_APP_ID"), client_secret: env("METAADZ_META_APP_SECRET"), redirect_uri: metaRedirectUri(), code,
      });
      const long = await metaGet<AnyObj>("oauth/access_token", "", {
        grant_type: "fb_exchange_token", client_id: env("METAADZ_META_APP_ID"), client_secret: env("METAADZ_META_APP_SECRET"), fb_exchange_token: short.access_token,
      });
      const token = long.access_token ?? short.access_token;
      const perms = await metaGet<AnyObj>("me/permissions", token);
      const granted = (perms.data ?? []).filter((p: AnyObj) => p.status === "granted").map((p: AnyObj) => p.permission);
      const asset = await upsertAsset(c.db, site, "meta", {
        status: "pending", status_detail: "Choose the ad account, Pixel and Page", scopes: granted,
        token_expires_at: long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : null,
      });
      await putSecret(c.db, asset.id, "meta_access_token", token);
      await audit(c.db, { owner_id: st.owner_id, site_id: site.id, actor: `user:${st.owner_id}`, route: "GET /connections/meta/callback", action: "connect_meta_oauth", detail: { scopes: granted } });
      return htmlPage("Meta connected", "Return to the app to choose which ad account, Pixel and Page it may use.", `metaadz://meta-connected?status=ok&site_id=${site.id}`);
    } catch (e) {
      console.error("meta oauth", e);
      return htmlPage("Meta connection failed", e instanceof Error ? e.message : "Unknown error");
    }
  }, { public: true });

  // System-user token path (recommended for a single business): paste token in the app, stored encrypted.
  r.add("POST", "/connections/meta/token", async (c) => {
    const site = await c.site();
    const token = reqString(c.body, "access_token", 1000);
    let me: AnyObj;
    try {
      me = await metaGet<AnyObj>("me", token, { fields: "id,name" });
    } catch (e) {
      throw metaErrorToHttp(e);
    }
    const asset = await upsertAsset(c.db, site, "meta", { status: "pending", status_detail: "Choose the ad account, Pixel and Page", display_name: me.name ?? null, scopes: ["system_user"] });
    await putSecret(c.db, asset.id, "meta_access_token", token);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /connections/meta/token", action: "connect_meta_token", target: me.id });
    return { connected: true, name: me.name ?? null };
  });

  r.add("POST", "/connections/meta/capi-token", async (c) => {
    const site = await c.site();
    const token = reqString(c.body, "access_token", 1000);
    const asset = await assetFor(c.db, site.id, "meta");
    if (!asset) throw new HttpError(409, "meta_not_connected", "Connect Meta first.");
    await putSecret(c.db, asset.id, "meta_capi_token", token);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /connections/meta/capi-token", action: "set_capi_token" });
    return { ok: true };
  });

  r.add("GET", "/connections/meta/assets", async (c) => {
    const site = await c.site();
    const asset = await assetFor(c.db, site.id, "meta");
    const token = asset ? await getSecret(c.db, asset.id, "meta_access_token") : null;
    if (!asset || !token) throw new HttpError(409, "meta_not_connected", "Connect Meta first.");
    try {
      const accounts = await metaGetAll<AnyObj>("me/adaccounts", token, { fields: "id,name,account_status,currency,timezone_name,business{id,name}", limit: 100 }, 5);
      const pages = await metaGetAll<AnyObj>("me/accounts", token, { fields: "id,name,instagram_business_account{id,username}", limit: 100 }, 5).catch(() => []);
      const pixelsByAccount: Record<string, AnyObj[]> = {};
      for (const a of accounts.slice(0, 25)) {
        pixelsByAccount[a.id] = await metaGetAll<AnyObj>(`${a.id}/adspixels`, token, { fields: "id,name,last_fired_time", limit: 50 }, 2).catch(() => []);
      }
      return {
        ad_accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, timezone: a.timezone_name, status: a.account_status, business: a.business ?? null, pixels: pixelsByAccount[a.id] ?? [] })),
        pages: pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram_business_account ?? null })),
        selected: { ad_account_id: asset.ad_account_id, pixel_id: asset.pixel_id, page_id: asset.page_id, instagram_actor_id: asset.instagram_actor_id },
      };
    } catch (e) {
      throw metaErrorToHttp(e);
    }
  });

  r.add("POST", "/connections/meta/select", async (c) => {
    const site = await c.site();
    const asset = await assetFor(c.db, site.id, "meta");
    const token = asset ? await getSecret(c.db, asset.id, "meta_access_token") : null;
    if (!asset || !token) throw new HttpError(409, "meta_not_connected", "Connect Meta first.");
    const act = normalizeAdAccountId(reqString(c.body, "ad_account_id", 40));
    const pixel = optString(c.body, "pixel_id", 40) ?? null;
    const page = optString(c.body, "page_id", 40) ?? null;
    const ig = optString(c.body, "instagram_actor_id", 40) ?? null;
    // Verify the token can actually reach each selected asset.
    try {
      const acct = await metaGet<AnyObj>(act, token, { fields: "id,name,currency,business{id}" });
      if (pixel) await metaGet(pixel, token, { fields: "id,name" });
      if (page) await metaGet(page, token, { fields: "id,name" });
      const updated = must(await c.db.from("metaadz_connected_assets").update({
        ad_account_id: act, pixel_id: pixel, page_id: page, instagram_actor_id: ig, business_id: acct.business?.id ?? null,
        display_name: acct.name ?? asset.display_name, status: "connected", status_detail: null, last_verified_at: new Date().toISOString(),
      }).eq("id", asset.id).select("id, ad_account_id, pixel_id, page_id, instagram_actor_id, display_name, status").single(), "saving selection");
      if (acct.currency && acct.currency !== site.currency) {
        await c.db.from("metaadz_sites").update({ currency: acct.currency }).eq("id", site.id);
      }
      await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /connections/meta/select", action: "select_meta_assets", detail: { act, pixel, page, ig } });
      return updated;
    } catch (e) {
      throw e instanceof HttpError ? e : metaErrorToHttp(e);
    }
  });

  r.add("DELETE", "/connections/:id", async (c) => {
    const asset = must(await c.db.from("metaadz_connected_assets").select("*").eq("id", c.params.id).eq("owner_id", c.userId).maybeSingle(), "loading connection") as AnyObj | null;
    if (!asset) throw new HttpError(404, "not_found", "Connection not found.");
    if (asset.provider === "meta" && c.url.searchParams.get("revoke") === "true") {
      const token = await getSecret(c.db, asset.id, "meta_access_token");
      if (token) await fetch(`https://graph.facebook.com/${graphVersion()}/me/permissions?access_token=${encodeURIComponent(token)}`, { method: "DELETE" }).catch(() => null);
    }
    await c.db.from("metaadz_asset_secrets").delete().eq("asset_id", asset.id);
    await c.db.from("metaadz_connected_assets").update({ status: "revoked", status_detail: "Disconnected by user" }).eq("id", asset.id);
    await audit(c.db, { owner_id: c.userId, site_id: asset.site_id, actor: c.actor, route: "DELETE /connections/:id", action: `disconnect_${asset.provider}` });
    return { ok: true };
  });
}
