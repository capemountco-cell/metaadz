import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { env } from "./env.ts";
import { HttpError } from "./http.ts";

let admin: SupabaseClient | null = null;

/** Service-role client. Only used server-side; every query MUST filter by owner_id / site ownership. */
export function adminClient(): SupabaseClient {
  if (!admin) {
    admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return admin;
}

export type Db = SupabaseClient;

// Rows are typed at call sites (supabase-js types are untyped without generated DB types).
// deno-lint-ignore no-explicit-any
export function must(res: { data: unknown; error: any }, what: string): any {
  if (res.error) {
    console.error(`db error (${what})`, res.error);
    throw new HttpError(500, "db_error", `Database error while ${what}.`);
  }
  return res.data;
}

export interface Site {
  id: string;
  owner_id: string;
  name: string;
  domain: string;
  is_primary: boolean;
  public_key: string;
  currency: string;
  timezone: string;
  conversion_definition: "one_time_purchase" | "first_subscription_payment" | "any_paid_checkout";
  send_capi_for_renewals: boolean;
  capi_enabled: boolean;
  capi_test_event_code: string | null;
  attribution_window: string;
  allowed_origins: string[];
  brand_profile: Record<string, unknown>;
  season_end_date: string | null;
  targeting_policy?: Record<string, unknown> | null;
  unit_economics?: Record<string, unknown> | null;
}

export async function siteForOwner(db: Db, ownerId: string, siteId: string): Promise<Site> {
  const site = must(await db.from("metaadz_sites").select("*").eq("id", siteId).eq("owner_id", ownerId).maybeSingle(), "loading site");
  if (!site) throw new HttpError(404, "site_not_found", "Site not found.");
  return site as Site;
}

export async function siteById(db: Db, siteId: string): Promise<Site | null> {
  return must(await db.from("metaadz_sites").select("*").eq("id", siteId).maybeSingle(), "loading site") as Site | null;
}

export interface OwnerSettings {
  owner_id: string;
  kill_switch: boolean;
  automation_mode: "dry_run" | "approval" | "auto";
  max_actions_per_day: number;
  account_daily_budget_cap_cents: number | null;
  stale_insights_hours: number;
  reporting_currency: string;
  timezone: string;
  data_retention_days: number;
  notify_on_failed_actions: boolean;
  boost_daily_budget_cap_cents?: number | null;
  boost_from?: string | null;
  boost_to?: string | null;
}

export async function ownerSettings(db: Db, ownerId: string): Promise<OwnerSettings> {
  const row = must(await db.from("metaadz_owner_settings").select("*").eq("owner_id", ownerId).maybeSingle(), "loading settings");
  if (row) return row as OwnerSettings;
  const created = must(await db.from("metaadz_owner_settings").insert({ owner_id: ownerId }).select("*").single(), "creating settings");
  return created as OwnerSettings;
}

export async function audit(
  db: Db,
  e: { owner_id: string; site_id?: string | null; actor: string; route: string; action: string; target?: string | null; detail?: unknown },
): Promise<void> {
  const { error } = await db.from("metaadz_audit_log").insert({ ...e, detail: e.detail ?? null });
  if (error) console.error("audit insert failed", error);
}

export async function raiseAlert(
  db: Db,
  a: { owner_id: string; site_id?: string | null; severity: "info" | "warning" | "critical"; kind: string; title: string; body?: string; dedupe_key?: string },
): Promise<void> {
  const { error } = await db.from("metaadz_alerts").insert(a);
  // 23505 = unique violation on dedupe_key: an identical unacknowledged alert already exists.
  if (error && error.code !== "23505") console.error("alert insert failed", error);
}
