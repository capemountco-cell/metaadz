// Competitor sync via the official Meta Ad Library API (GET /{version}/ads_archive). No scraping.
// Token: Vault secret metaadz_ad_library_token if set, else the site's connected Meta token.
// Tokens are never logged; any URL that is logged has access_token removed.
import {
  AD_ARCHIVE_FIELDS,
  classifyAngle,
  type CompetitorAdRow,
  DEFAULT_COMPETITOR_COUNTRIES,
  parseAdArchiveRow,
  type Scoreboard,
  scoreboard,
  type ScoreInput,
} from "./core/competitors.ts";
import { type Db, must } from "./db.ts";
import { optionalServerSecret } from "./env.ts";
import { HttpError } from "./http.ts";
import { graphBase } from "./meta.ts";
import { assetFor, getSecret } from "./secrets.ts";

export const MAX_PAGES = 15;
export const LOOKBACK_DAYS = 120;
export const STALE_HOURS = 20;

export interface Competitor {
  id: string;
  owner_id: string;
  site_id: string;
  label: string;
  page_ids: string[];
  search_terms: string[];
  countries: string[];
  active: boolean;
  last_synced_at: string | null;
  last_sync_error?: string | null;
  created_at: string;
}

export interface CompetitorSyncResult {
  competitor_id: string;
  fetched: number;
  saved: number;
  pages: number;
  truncated: boolean;
}

export const AD_LIBRARY_NOT_APPROVED =
  "Ad Library access not approved yet — finish identity confirmation at facebook.com/ads/library/api, then sync again.";

/** Removes access_token from a URL before it is logged or returned. */
export function redactUrl(u: string): string {
  try {
    const url = new URL(u);
    url.searchParams.delete("access_token");
    return url.toString();
  } catch {
    return u.replace(/access_token=[^&\s]+/g, "access_token=REDACTED");
  }
}

async function adLibraryToken(db: Db, siteId: string): Promise<string> {
  const vault = await optionalServerSecret("ad_library_token");
  if (vault) return vault;
  const asset = await assetFor(db, siteId, "meta");
  const token = asset ? await getSecret(db, asset.id, "meta_access_token") : null;
  if (!token) {
    throw new HttpError(409, "no_ad_library_token", "No Ad Library token. Connect Meta in Settings or store metaadz_ad_library_token in Supabase Vault.");
  }
  return token;
}

// deno-lint-ignore no-explicit-any
function libraryError(status: number, body: any): HttpError {
  const err = body?.error ?? {};
  const code = Number(err.code);
  const sub = Number(err.error_subcode);
  if (code === 10 || sub === 2332002) return new HttpError(403, "ad_library_not_approved", AD_LIBRARY_NOT_APPROVED);
  if (code === 190 || code === 102) return new HttpError(401, "meta_auth", "The Meta token for the Ad Library expired or was revoked. Reconnect Meta in Settings.");
  if ([4, 17, 32, 613].includes(code)) return new HttpError(429, "meta_rate_limited", "Ad Library rate limit reached. Try again later.");
  const msg = typeof err.message === "string" ? err.message.slice(0, 300) : `HTTP ${status}`;
  return new HttpError(502, "ad_library_error", `Ad Library: ${msg}`);
}

async function fetchPage(url: URL, token: string): Promise<{ data: unknown[]; next: string | null }> {
  url.searchParams.set("access_token", token);
  let res: Response;
  try {
    res = await fetch(url, { method: "GET" });
  } catch {
    console.error("ad library network error", redactUrl(url.toString()));
    throw new HttpError(502, "ad_library_error", "Ad Library request failed (network).");
  }
  const text = await res.text();
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!res.ok) {
    console.error("ad library error", res.status, redactUrl(url.toString()), body?.error?.code, body?.error?.error_subcode);
    throw libraryError(res.status, body);
  }
  const next = typeof body?.paging?.next === "string" ? body.paging.next : null;
  return { data: Array.isArray(body?.data) ? body.data : [], next };
}

/** Pure: the ads_archive query for one search (page ids or one search term). */
export function archiveQuery(
  c: Pick<Competitor, "countries">,
  search: { page_ids?: string[]; term?: string },
  now: Date,
): Record<string, string> {
  const min = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const q: Record<string, string> = {
    ad_type: "ALL",
    ad_active_status: "ALL",
    ad_reached_countries: JSON.stringify(c.countries.length ? c.countries : DEFAULT_COMPETITOR_COUNTRIES),
    ad_delivery_date_min: min,
    fields: AD_ARCHIVE_FIELDS,
    limit: "100",
  };
  if (search.page_ids?.length) q.search_page_ids = JSON.stringify(search.page_ids);
  if (search.term) q.search_terms = search.term;
  return q;
}

export async function syncCompetitor(db: Db, c: Competitor, now = new Date()): Promise<CompetitorSyncResult> {
  const token = await adLibraryToken(db, c.site_id);
  const searches: Array<{ page_ids?: string[]; term?: string }> = [];
  if (c.page_ids.length) searches.push({ page_ids: c.page_ids });
  for (const term of c.search_terms) searches.push({ term });
  if (!searches.length) throw new HttpError(422, "nothing_to_search", "Add at least one Page ID or search term.");

  const rows = new Map<string, CompetitorAdRow>();
  let pages = 0;
  let truncated = false;
  try {
    for (const s of searches) {
      const url = new URL(`${graphBase()}/ads_archive`);
      for (const [k, v] of Object.entries(archiveQuery(c, s, now))) url.searchParams.set(k, v);
      let next: string | null = url.toString();
      while (next && pages < MAX_PAGES) {
        const page = await fetchPage(new URL(next), token);
        pages += 1;
        for (const raw of page.data) {
          const row = parseAdArchiveRow(raw);
          if (row) rows.set(row.library_id, row);
        }
        next = page.next;
      }
      if (next) truncated = true;
      if (pages >= MAX_PAGES) break;
    }
  } catch (e) {
    const msg = e instanceof HttpError ? e.message : "Ad Library sync failed.";
    await db.from("metaadz_competitors").update({ last_sync_error: msg }).eq("id", c.id).eq("owner_id", c.owner_id);
    throw e;
  }

  const seenAt = now.toISOString();
  const upserts = [...rows.values()].map((r) => ({
    owner_id: c.owner_id,
    competitor_id: c.id,
    ...r,
    angle: classifyAngle([...r.bodies, ...r.link_titles, ...r.link_descriptions, ...r.link_captions]),
    last_seen_at: seenAt,
  }));
  for (let i = 0; i < upserts.length; i += 200) {
    must(
      await db.from("metaadz_competitor_ads").upsert(upserts.slice(i, i + 200), { onConflict: "competitor_id,library_id" }),
      "saving competitor ads",
    );
  }
  must(
    await db.from("metaadz_competitors").update({ last_synced_at: seenAt, last_sync_error: null }).eq("id", c.id).eq("owner_id", c.owner_id),
    "saving competitor sync time",
  );
  return { competitor_id: c.id, fetched: rows.size, saved: upserts.length, pages, truncated };
}

/** Cron: active competitors not synced in the last STALE_HOURS hours. */
export async function syncStaleCompetitors(db: Db, now = new Date()): Promise<Record<string, unknown>> {
  const cutoff = new Date(now.getTime() - STALE_HOURS * 3_600_000).toISOString();
  const due = must(
    await db.from("metaadz_competitors").select("*").eq("active", true)
      .or(`last_synced_at.is.null,last_synced_at.lt.${cutoff}`).order("last_synced_at", { ascending: true, nullsFirst: true }).limit(25),
    "loading competitors",
  ) as Competitor[];
  const out: Record<string, unknown> = {};
  for (const c of due) {
    try {
      const r = await syncCompetitor(db, c, now);
      out[c.id] = { saved: r.saved, pages: r.pages, truncated: r.truncated };
    } catch (e) {
      out[c.id] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { due: due.length, results: out };
}

/** Scoreboard for every competitor of a site. Selects metadata columns only, never ad wording. */
export async function siteScoreboard(db: Db, ownerId: string, siteId: string, today: string): Promise<Scoreboard> {
  const comps = must(
    await db.from("metaadz_competitors").select("id").eq("owner_id", ownerId).eq("site_id", siteId),
    "loading competitors",
  ) as Array<{ id: string }>;
  if (!comps.length) return scoreboard([], today);
  const ads = must(
    await db.from("metaadz_competitor_ads").select("library_id, angle, started_on, stopped_on, snapshot_url, page_name")
      .eq("owner_id", ownerId).in("competitor_id", comps.map((c) => c.id)).limit(5000),
    "loading competitor ads",
  ) as ScoreInput[];
  return scoreboard(ads, today);
}
