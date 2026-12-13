// Competitor tracker (Meta Ad Library API). Owner-scoped: every query filters by owner_id and the
// site is ownership-checked by c.site(). Responses never include competitor ad wording.
import { type Competitor, siteScoreboard, syncCompetitor } from "../_shared/competitorSync.ts";
import { localDate } from "../_shared/core/hourly.ts";
import { audit, must, type Site } from "../_shared/db.ts";
import { HttpError, optBool, optString, reqString, uuidParam } from "../_shared/http.ts";
import type { Ctx, Router } from "./router.ts";

const PAGE_ID = /^\d{1,25}$/;
const COUNTRY = /^[A-Z]{2}$/;
const MAX_ITEMS = 10;

const COLUMNS = "id, owner_id, site_id, label, page_ids, search_terms, countries, active, last_synced_at, last_sync_error, created_at";

function stringList(b: Record<string, unknown>, k: string, max: number, maxLen: number): string[] | undefined {
  const v = b[k];
  if (v === undefined) return undefined;
  if (v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new HttpError(400, "invalid_input", `${k} must be a list of strings.`);
  const out = [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))];
  if (out.length > max) throw new HttpError(400, "invalid_input", `${k} can have at most ${max} entries.`);
  if (out.some((s) => s.length > maxLen)) throw new HttpError(400, "invalid_input", `Each ${k} entry must be ${maxLen} characters or fewer.`);
  return out;
}

function competitorFields(b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const label = optString(b, "label", 120);
  if (label === null) throw new HttpError(400, "invalid_input", "label can't be empty.");
  if (label !== undefined) out.label = label;
  const pageIds = stringList(b, "page_ids", MAX_ITEMS, 25);
  if (pageIds !== undefined) {
    if (pageIds.some((p) => !PAGE_ID.test(p))) throw new HttpError(400, "invalid_input", "page_ids must be numeric Facebook Page IDs.");
    out.page_ids = pageIds;
  }
  const terms = stringList(b, "search_terms", MAX_ITEMS, 100);
  if (terms !== undefined) out.search_terms = terms;
  const countries = stringList(b, "countries", 30, 2)?.map((c) => c.toUpperCase());
  if (countries !== undefined) {
    if (countries.some((c) => !COUNTRY.test(c))) throw new HttpError(400, "invalid_input", "countries must be 2-letter country codes.");
    if (countries.length) out.countries = countries;
  }
  const active = optBool(b, "active");
  if (active !== undefined) out.active = active;
  return out;
}

async function ownedCompetitor(c: Ctx): Promise<Competitor> {
  const id = uuidParam(c.params.id, "id");
  const row = must(
    await c.db.from("metaadz_competitors").select(COLUMNS).eq("id", id).eq("owner_id", c.userId).maybeSingle(),
    "loading competitor",
  ) as Competitor | null;
  if (!row) throw new HttpError(404, "not_found", "Competitor not found.");
  return row;
}

function siteToday(site: Site): string {
  try {
    return localDate(new Date(), site.timezone);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function registerCompetitorRoutes(r: Router): void {
  // GET /competitors?site_id=..
  r.add("GET", "/competitors", async (c) => {
    const site = await c.site();
    const rows = must(
      await c.db.from("metaadz_competitors").select(COLUMNS).eq("owner_id", c.userId).eq("site_id", site.id).order("created_at"),
      "loading competitors",
    ) as Competitor[];
    const out = [];
    for (const row of rows) {
      const { count } = await c.db.from("metaadz_competitor_ads").select("id", { count: "exact", head: true })
        .eq("owner_id", c.userId).eq("competitor_id", row.id);
      out.push({ ...row, ad_count: count ?? 0 });
    }
    return out;
  });

  // GET /competitors/scoreboard?site_id=..  per-angle stats + long-runners (metadata + snapshot link only)
  r.add("GET", "/competitors/scoreboard", async (c) => {
    const site = await c.site();
    return await siteScoreboard(c.db, c.userId, site.id, siteToday(site));
  });

  r.add("POST", "/competitors", async (c) => {
    const site = await c.site();
    reqString(c.body, "label", 120);
    const f = competitorFields(c.body);
    if (!(f.page_ids as string[] | undefined)?.length && !(f.search_terms as string[] | undefined)?.length) {
      throw new HttpError(400, "invalid_input", "Add at least one Page ID or search term.");
    }
    const existing = must(
      await c.db.from("metaadz_competitors").select("id", { count: "exact" }).eq("owner_id", c.userId).eq("site_id", site.id),
      "counting competitors",
    ) as unknown[];
    if (existing.length >= 25) throw new HttpError(422, "too_many", "A site can track up to 25 competitors.");
    const row = must(
      await c.db.from("metaadz_competitors").insert({ owner_id: c.userId, site_id: site.id, ...f }).select(COLUMNS).single(),
      "saving competitor",
    ) as Competitor;
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /competitors", action: "add_competitor", target: row.id });
    return row;
  });

  r.add("PATCH", "/competitors/:id", async (c) => {
    const existing = await ownedCompetitor(c);
    const f = competitorFields(c.body);
    const pageIds = (f.page_ids as string[] | undefined) ?? existing.page_ids;
    const terms = (f.search_terms as string[] | undefined) ?? existing.search_terms;
    if (!pageIds.length && !terms.length) throw new HttpError(400, "invalid_input", "Keep at least one Page ID or search term.");
    const row = must(
      await c.db.from("metaadz_competitors").update(f).eq("id", existing.id).eq("owner_id", c.userId).select(COLUMNS).single(),
      "saving competitor",
    );
    await audit(c.db, { owner_id: c.userId, site_id: existing.site_id, actor: c.actor, route: "PATCH /competitors/:id", action: "edit_competitor", target: existing.id });
    return row;
  });

  r.add("DELETE", "/competitors/:id", async (c) => {
    const existing = await ownedCompetitor(c);
    must(await c.db.from("metaadz_competitors").delete().eq("id", existing.id).eq("owner_id", c.userId), "deleting competitor");
    await audit(c.db, { owner_id: c.userId, site_id: existing.site_id, actor: c.actor, route: "DELETE /competitors/:id", action: "delete_competitor", target: existing.id });
    return { ok: true };
  });

  r.add("POST", "/competitors/:id/sync", async (c) => {
    const existing = await ownedCompetitor(c);
    const result = await syncCompetitor(c.db, existing);
    await audit(c.db, {
      owner_id: c.userId, site_id: existing.site_id, actor: c.actor, route: "POST /competitors/:id/sync", action: "sync_competitor",
      target: existing.id, detail: { saved: result.saved, pages: result.pages, truncated: result.truncated },
    });
    return result;
  });
}
