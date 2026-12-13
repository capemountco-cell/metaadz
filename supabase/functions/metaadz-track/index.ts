// POST /functions/v1/metaadz-track  — first-party attribution beacon from the website tracker.
// Body: { site_key, anonymous_id, fbp?, fbc?, fbclid?, utm_*?, landing_url?, referrer_url?, consent?, user_id? }
// Returns { attribution_id } so the site's server can pass it into Stripe Checkout metadata.
// Public, write-only, origin-restricted. Stores no email or name.
import { fbcFromFbclid, isValidFbc, isValidFbp, parseMetaIdsFromUtm } from "../_shared/core/metaMapping.ts";
import { adminClient } from "../_shared/db.ts";

const ID = /^[A-Za-z0-9._:-]{8,128}$/;
const clip = (v: unknown, n: number): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, n) : null);

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const ok = origin && allowed.some((a) => a === origin);
  return ok
    ? { "Access-Control-Allow-Origin": origin!, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" }
    : {};
}

function siteOrigins(domain: string, extra: string[]): string[] {
  const bare = domain.replace(/^www\./, "");
  return [`https://${bare}`, `https://www.${bare}`, ...extra];
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    // Preflight: we can't know the site yet, so echo only well-formed https origins; the POST is re-checked.
    const h = origin?.startsWith("https://") ? corsHeaders(origin, [origin]) : {};
    return new Response(null, { status: 204, headers: h });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  // deno-lint-ignore no-explicit-any
  let b: any;
  try {
    b = JSON.parse(await req.text());
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const siteKey = clip(b.site_key, 80);
  const anon = clip(b.anonymous_id, 128);
  if (!siteKey || !anon || !ID.test(anon)) return new Response("bad request", { status: 400 });

  const db = adminClient();
  const { data: site } = await db.from("metaadz_sites").select("id, owner_id, domain, allowed_origins").eq("public_key", siteKey).maybeSingle();
  if (!site) return new Response("unknown site", { status: 404 });
  const allowed = siteOrigins(site.domain, site.allowed_origins ?? []);
  const headers = { "Content-Type": "application/json", ...corsHeaders(origin, allowed) };
  // Browsers always send Origin on cross-site POST; server-to-server calls (no Origin) are allowed.
  if (origin && !allowed.includes(origin)) return new Response(JSON.stringify({ error: "origin not allowed" }), { status: 403, headers });

  const consent = b.consent === "granted" || b.consent === "denied" ? b.consent : "unknown";
  const denied = consent === "denied";
  const fbclid = denied ? null : clip(b.fbclid, 500);
  let fbc = denied ? null : clip(b.fbc, 600);
  if (!isValidFbc(fbc)) fbc = fbclid ? fbcFromFbclid(fbclid, Date.now()) : null;
  const fbp = denied ? null : (isValidFbp(clip(b.fbp, 100)) ? clip(b.fbp, 100) : null);
  const utm = {
    utm_source: clip(b.utm_source, 200), utm_medium: clip(b.utm_medium, 200), utm_campaign: clip(b.utm_campaign, 200),
    utm_content: clip(b.utm_content, 200), utm_term: clip(b.utm_term, 200),
  };
  const ids = parseMetaIdsFromUtm({ ...utm, utm_id: clip(b.utm_id, 200) });
  const ip = denied ? null : (req.headers.get("x-forwarded-for")?.split(",")[0].trim() || null);
  const ua = clip(req.headers.get("user-agent"), 500);
  const now = new Date().toISOString();

  const { data: existing } = await db.from("metaadz_visitor_attribution").select("*").eq("site_id", site.id).eq("anonymous_id", anon).maybeSingle();
  let id: string;
  if (!existing) {
    const { data, error } = await db.from("metaadz_visitor_attribution").insert({
      owner_id: site.owner_id, site_id: site.id, anonymous_id: anon, user_id: clip(b.user_id, 200),
      fbp, fbc, fbclid, ...utm, meta_campaign_id: ids.campaignId ?? null, meta_adset_id: ids.adsetId ?? null, meta_ad_id: ids.adId ?? null,
      landing_url: clip(b.landing_url, 2000), referrer_url: clip(b.referrer_url, 2000), client_user_agent: ua, client_ip_address: ip,
      consent_state: consent,
    }).select("id").single();
    if (error) {
      console.error("track insert", error);
      return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers });
    }
    id = data.id;
  } else {
    // Keep first-touch UTMs; refresh click ids and identifiers (last non-null wins), bump last touch.
    const hasNewAdClick = !!ids.adId;
    const patch: Record<string, unknown> = {
      last_touch_at: now,
      touch_count: (existing.touch_count ?? 1) + 1,
      consent_state: consent === "unknown" ? existing.consent_state : consent,
      client_user_agent: ua ?? existing.client_user_agent,
    };
    if (!denied) {
      if (fbp) patch.fbp = fbp;
      if (fbc) patch.fbc = fbc;
      if (fbclid) patch.fbclid = fbclid;
      if (ip) patch.client_ip_address = ip;
    } else {
      Object.assign(patch, { fbp: null, fbc: null, fbclid: null, client_ip_address: null });
    }
    if (hasNewAdClick) {
      // A newer paid click re-attributes the visitor to that ad (last paid click).
      Object.assign(patch, utm, { meta_campaign_id: ids.campaignId ?? null, meta_adset_id: ids.adsetId ?? null, meta_ad_id: ids.adId });
    }
    const uid = clip(b.user_id, 200);
    if (uid) patch.user_id = uid;
    await db.from("metaadz_visitor_attribution").update(patch).eq("id", existing.id);
    id = existing.id;
  }
  return new Response(JSON.stringify({ attribution_id: id }), { status: 200, headers });
});
