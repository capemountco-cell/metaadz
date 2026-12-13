// Per-site targeting guardrails. Pure.
// Stops money leaking to countries, ages and placements a site doesn't sell to.

export type Placements = "advantage_plus" | "facebook_instagram_feeds";

export interface TargetingPolicy {
  /** ISO-3166 alpha-2 codes. Empty or missing = no restriction. */
  allowed_countries?: string[];
  /** Countries a new draft starts with. Defaults to allowed_countries. */
  default_countries?: string[];
  default_age_min?: number;
  default_age_max?: number;
  default_placements?: Placements;
  /** If true, drafts must use Facebook + Instagram feeds (no Audience Network, no Messenger). */
  require_feeds_only?: boolean;
}

export interface TargetingDraft {
  countries?: string[];
  age_min?: number;
  age_max?: number;
  placements?: Placements;
  existing_adset_id?: string | null;
}

export interface TargetingIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
}

const CC = /^[A-Z]{2}$/;

/** Cleans a policy coming from the API. Throws a message string on bad input. */
export function normalizePolicy(input: unknown): TargetingPolicy {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw "targeting_policy must be an object.";
  const i = input as Record<string, unknown>;
  const out: TargetingPolicy = {};
  const countries = (v: unknown, key: string): string[] => {
    if (!Array.isArray(v)) throw `${key} must be a list of 2-letter country codes.`;
    const list = [...new Set(v.map((x) => String(x).trim().toUpperCase()))];
    const bad = list.filter((x) => !CC.test(x));
    if (bad.length) throw `${key} has invalid country codes: ${bad.join(", ")}.`;
    return list.slice(0, 100);
  };
  if (i.allowed_countries !== undefined) out.allowed_countries = countries(i.allowed_countries, "allowed_countries");
  if (i.default_countries !== undefined) out.default_countries = countries(i.default_countries, "default_countries");
  for (const k of ["default_age_min", "default_age_max"] as const) {
    if (i[k] === undefined) continue;
    const n = Number(i[k]);
    if (!Number.isInteger(n) || n < 18 || n > 65) throw `${k} must be a whole number from 18 to 65.`;
    out[k] = n;
  }
  if (out.default_age_min && out.default_age_max && out.default_age_min > out.default_age_max) throw "default_age_min must be at most default_age_max.";
  if (i.default_placements !== undefined) {
    if (i.default_placements !== "advantage_plus" && i.default_placements !== "facebook_instagram_feeds") throw "default_placements must be advantage_plus or facebook_instagram_feeds.";
    out.default_placements = i.default_placements;
  }
  if (i.require_feeds_only !== undefined) out.require_feeds_only = i.require_feeds_only === true;
  if (out.allowed_countries?.length && out.default_countries) {
    const outside = out.default_countries.filter((c) => !out.allowed_countries!.includes(c));
    if (outside.length) throw `default_countries must be inside allowed_countries (not: ${outside.join(", ")}).`;
  }
  return out;
}

/** Fills targeting fields the caller didn't set from the site's policy. */
export function applyPolicyDefaults<T extends TargetingDraft>(draft: T, policy: TargetingPolicy | null | undefined): T {
  const p = policy ?? {};
  const out = { ...draft };
  if (!out.countries || out.countries.length === 0) {
    const d = p.default_countries?.length ? p.default_countries : p.allowed_countries;
    if (d?.length) out.countries = [...d];
  }
  if (out.age_min === undefined && p.default_age_min) out.age_min = p.default_age_min;
  if (out.age_max === undefined && p.default_age_max) out.age_max = p.default_age_max;
  if (out.placements === undefined) {
    if (p.require_feeds_only) out.placements = "facebook_instagram_feeds";
    else if (p.default_placements) out.placements = p.default_placements;
  }
  return out;
}

/** Checks a draft against the site's policy. Drafts that reuse an existing ad set keep that ad set's targeting. */
export function checkTargeting(draft: TargetingDraft, policy: TargetingPolicy | null | undefined): TargetingIssue[] {
  const p = policy ?? {};
  const out: TargetingIssue[] = [];
  if (draft.existing_adset_id) return out;
  const allowed = p.allowed_countries ?? [];
  if (allowed.length) {
    const outside = (draft.countries ?? []).filter((c) => !allowed.includes(c));
    if (outside.length) {
      out.push({
        severity: "error",
        code: "country_not_allowed",
        message: `${outside.join(", ")} ${outside.length > 1 ? "are" : "is"} outside this site's countries (${allowed.join(", ")}). Change the site's country list first if you really sell there.`,
      });
    }
  }
  if (p.require_feeds_only && draft.placements !== "facebook_instagram_feeds") {
    out.push({ severity: "error", code: "placements_feeds_only", message: "This site runs on Facebook and Instagram feeds only (no Audience Network). Switch placements to feeds." });
  }
  if (p.default_age_min && draft.age_min !== undefined && draft.age_min < p.default_age_min) {
    out.push({ severity: "warning", code: "age_below_default", message: `Minimum age ${draft.age_min} is below this site's usual ${p.default_age_min}. Younger audiences are cheaper but buy less.` });
  }
  return out;
}
