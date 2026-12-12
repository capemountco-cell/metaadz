// Pre-publish validation for ad drafts. Pure.
import { hasBlockingIssues, type LintIssue } from "./creativeLint.ts";
import { checkTargeting, type Placements, type TargetingPolicy } from "./targeting.ts";

export interface DraftForValidation {
  name: string;
  objective: string;
  daily_budget_cents: number;
  countries: string[];
  age_min: number;
  age_max: number;
  placements?: Placements;
  existing_campaign_id?: string | null;
  existing_adset_id?: string | null;
  start_time?: string | null;
  end_time?: string | null;
}

export interface AssetsForValidation {
  ad_account_id?: string | null;
  pixel_id?: string | null;
  page_id?: string | null;
  meta_status?: string | null;
  account_currency?: string | null;
}

export interface ValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
}

export const SUPPORTED_OBJECTIVES = ["OUTCOME_SALES", "OUTCOME_LEADS", "OUTCOME_TRAFFIC"];

export function validateAdDraft(
  d: DraftForValidation,
  creativeIssues: LintIssue[] | null,
  assets: AssetsForValidation,
  opts: { maxDailyBudgetCents?: number | null; now?: Date; policy?: TargetingPolicy | null } = {},
): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const now = opts.now ?? new Date();
  if (!d.name.trim()) out.push({ severity: "error", code: "name_missing", message: "Give the campaign a name." });
  if (!SUPPORTED_OBJECTIVES.includes(d.objective)) out.push({ severity: "error", code: "objective", message: `Objective ${d.objective} isn't supported.` });
  if (!assets.ad_account_id) out.push({ severity: "error", code: "no_ad_account", message: "Connect and select a Meta ad account." });
  if (!assets.page_id) out.push({ severity: "error", code: "no_page", message: "Select the Facebook Page the ad runs as." });
  if (d.objective === "OUTCOME_SALES" && !assets.pixel_id) out.push({ severity: "error", code: "no_pixel", message: "Sales campaigns need a Pixel/dataset for the Purchase event." });
  if (assets.meta_status && assets.meta_status !== "connected") out.push({ severity: "error", code: "meta_disconnected", message: "Meta connection needs attention." });
  if (creativeIssues === null) out.push({ severity: "error", code: "no_creative", message: "Attach a creative draft." });
  else if (hasBlockingIssues(creativeIssues)) out.push({ severity: "error", code: "creative_lint", message: "Fix the creative's errors first." });
  if (!Number.isInteger(d.daily_budget_cents) || d.daily_budget_cents < 100) out.push({ severity: "error", code: "budget_low", message: "Daily budget must be at least 1.00." });
  if (opts.maxDailyBudgetCents && d.daily_budget_cents > opts.maxDailyBudgetCents) {
    out.push({ severity: "error", code: "budget_cap", message: "Daily budget exceeds your account daily cap." });
  }
  if (!d.existing_adset_id) {
    if (d.countries.length === 0) out.push({ severity: "error", code: "no_geo", message: "Pick at least one country." });
    if (d.age_min < 18 || d.age_max > 65 || d.age_min > d.age_max) out.push({ severity: "error", code: "age", message: "Age range must be within 18-65." });
  }
  out.push(...checkTargeting(d, opts.policy));
  if (d.end_time && Date.parse(d.end_time) <= now.getTime()) out.push({ severity: "error", code: "end_past", message: "End time is in the past." });
  if (d.start_time && d.end_time && Date.parse(d.end_time) <= Date.parse(d.start_time)) out.push({ severity: "error", code: "end_before_start", message: "End time must be after start." });
  if (!d.end_time) out.push({ severity: "warning", code: "no_end", message: "No end date. Seasonal campaigns should end when the season does." });
  return out;
}
