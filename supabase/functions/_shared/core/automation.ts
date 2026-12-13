// Deterministic, auditable automation rules. Pure: produces proposed actions + an evaluation report.
// The LLM never decides live spend changes; these rules do, inside user-set limits.
// CTR is deliberately NOT an input: a click-through rate is not evidence that an ad converts.

export type RuleKind = "pause_no_purchases" | "pause_high_cpa" | "scale_winner" | "season_end_pause";
export type AutomationMode = "dry_run" | "approval" | "auto";
export type ProposedStatus = "recommended" | "pending_approval" | "approved";

export interface Rule {
  id: string;
  name: string;
  kind: RuleKind;
  scope_level: "ad" | "adset" | "campaign";
  scope_meta_ids: string[];
  enabled: boolean;
  conditions: Record<string, unknown>;
  target_cpa_cents: number | null;
  budget_cap_cents: number | null;
  cooldown_hours: number;
  require_approval: boolean;
  dry_run: boolean;
}

export interface ObjectState {
  meta_id: string;
  level: "ad" | "adset" | "campaign";
  name: string | null;
  status: string | null;            // configured status, e.g. ACTIVE / PAUSED
  daily_budget_cents: number | null;
  // Window metrics (window chosen by the runner; excludes the attribution-lag tail)
  spend_cents: number;
  stripe_purchases: number;
  stripe_revenue_cents: number;
  meta_purchases: number;
  first_delivery_date: string | null;
  days_with_delivery: number;
  /** Spend on the last complete day (yesterday). Used to check an ad set is actually using its budget. */
  last_day_spend_cents?: number | null;
}

export interface Context {
  now: Date;
  ownerMode: AutomationMode;
  killSwitch: boolean;
  insightsFetchedAt: Date | null;
  staleInsightsHours: number;
  /** Actions created within the max cooldown horizon, any status. */
  recentActions: Array<{ object_meta_id: string; created_at: string; status: string }>;
  /** Objects that already have an open (recommended/pending/approved/executing) action. */
  openActionObjectIds: Set<string>;
  actionsToday: number;
  maxActionsPerDay: number;
  accountDailyCapCents: number | null;
  /** Sum of daily budgets of ACTIVE ad sets/campaigns that carry budget. */
  currentAccountDailyBudgetCents: number;
  seasonEndDate: string | null;     // YYYY-MM-DD in the site's timezone
  attributionCoverage: number | null; // 0..1, from the summary
}

export interface ProposedAction {
  rule_id: string;
  rule_name: string;
  action: "pause" | "set_daily_budget";
  object_level: ObjectState["level"];
  object_meta_id: string;
  object_name: string | null;
  before_value: Record<string, unknown>;
  after_value: Record<string, unknown>;
  evidence: Record<string, unknown>;
  reason: string;
  status: ProposedStatus;
}

export interface Skip {
  rule_id: string;
  object_meta_id: string | null;
  reason: string;
}

export interface Evaluation {
  actions: ProposedAction[];
  skipped: Skip[];
  blocked: string | null; // global block reason (kill switch, stale data)
}

const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

export const RULE_DEFAULTS: Record<RuleKind, Record<string, number | string>> = {
  pause_no_purchases: { min_days: 3, min_spend_multiple_of_target_cpa: 2, min_attribution_coverage: 0.5 },
  pause_high_cpa: { min_days: 3, min_spend_cents: 0, cpa_multiple: 2.5 },
  scale_winner: { min_purchases: 3, window_days: 3, increase_pct: 20, stop_scaling_days_before_season_end: 1, min_budget_utilization: 0 },
  season_end_pause: { pause_at_hour_local: 0 },
};

function daysBetween(fromDate: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1;
}

export function resolveStatus(rule: Rule, ownerMode: AutomationMode): ProposedStatus {
  if (rule.dry_run || ownerMode === "dry_run") return "recommended";
  if (rule.require_approval || ownerMode === "approval") return "pending_approval";
  return "approved";
}

/** Validates that a rule has the user-set limits it needs before it may act automatically. */
export function ruleReadiness(rule: Rule): string[] {
  const problems: string[] = [];
  if (rule.kind === "pause_no_purchases" && !rule.target_cpa_cents && !num(rule.conditions.min_spend_cents, 0)) {
    problems.push("Set a target CPA or a minimum spend before this rule can pause anything.");
  }
  if (rule.kind === "pause_high_cpa" && !rule.target_cpa_cents) problems.push("Set a target CPA.");
  if (rule.kind === "scale_winner") {
    if (!rule.target_cpa_cents) problems.push("Set a target CPA.");
    if (!rule.budget_cap_cents) problems.push("Set a per-ad-set daily budget cap.");
    if (rule.scope_level === "ad") problems.push("Scaling changes budgets, which live on ad sets or campaigns. Use ad set or campaign scope.");
  }
  if (rule.kind === "season_end_pause" && rule.scope_level === "ad") {
    problems.push("Season-end pause should target campaigns or ad sets.");
  }
  return problems;
}

export function evaluateRules(rules: Rule[], objects: ObjectState[], ctx: Context): Evaluation {
  const skipped: Skip[] = [];
  if (ctx.killSwitch) return { actions: [], skipped, blocked: "Kill switch is on. No actions proposed." };

  const insightsAgeH = ctx.insightsFetchedAt ? (ctx.now.getTime() - ctx.insightsFetchedAt.getTime()) / 3_600_000 : Infinity;
  const insightsStale = insightsAgeH > ctx.staleInsightsHours;

  const candidates: ProposedAction[] = [];
  const todayIso = ctx.now.toISOString().slice(0, 10);

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const readiness = ruleReadiness(rule);
    if (readiness.length > 0) {
      skipped.push({ rule_id: rule.id, object_meta_id: null, reason: `Rule not ready: ${readiness.join(" ")}` });
      continue;
    }
    if (rule.kind !== "season_end_pause" && insightsStale) {
      skipped.push({
        rule_id: rule.id,
        object_meta_id: null,
        reason: ctx.insightsFetchedAt
          ? `Insights are ${insightsAgeH.toFixed(1)}h old (limit ${ctx.staleInsightsHours}h). Waiting for a fresh sync.`
          : "No Insights synced yet.",
      });
      continue;
    }
    const c = { ...RULE_DEFAULTS[rule.kind], ...rule.conditions } as Record<string, unknown>;
    const scoped = objects.filter(
      (o) => o.level === rule.scope_level && (rule.scope_meta_ids.length === 0 || rule.scope_meta_ids.includes(o.meta_id)),
    );
    const status = resolveStatus(rule, ctx.ownerMode);

    for (const o of scoped) {
      if (o.status !== "ACTIVE") continue;
      const base = {
        rule_id: rule.id,
        rule_name: rule.name,
        object_level: o.level,
        object_meta_id: o.meta_id,
        object_name: o.name,
        status,
      };
      const evidence = {
        window_spend_cents: o.spend_cents,
        stripe_purchases: o.stripe_purchases,
        stripe_revenue_cents: o.stripe_revenue_cents,
        meta_purchases: o.meta_purchases,
        first_delivery_date: o.first_delivery_date,
        days_with_delivery: o.days_with_delivery,
        target_cpa_cents: rule.target_cpa_cents,
        insights_fetched_at: ctx.insightsFetchedAt?.toISOString() ?? null,
        attribution_coverage: ctx.attributionCoverage,
      };
      const age = o.first_delivery_date ? daysBetween(o.first_delivery_date, ctx.now) : 0;

      switch (rule.kind) {
        case "pause_no_purchases": {
          const minDays = num(c.min_days, 3);
          const spendFloor = Math.max(
            num(c.min_spend_cents, 0),
            rule.target_cpa_cents ? Math.round(rule.target_cpa_cents * num(c.min_spend_multiple_of_target_cpa, 2)) : 0,
          );
          if (age < minDays) {
            skipped.push({ rule_id: rule.id, object_meta_id: o.meta_id, reason: `Running ${age}d < minimum ${minDays}d.` });
            break;
          }
          if (o.spend_cents < spendFloor) {
            skipped.push({ rule_id: rule.id, object_meta_id: o.meta_id, reason: `Spend below evaluation threshold.` });
            break;
          }
          if (o.stripe_purchases > 0) break;
          const minCov = num(c.min_attribution_coverage, 0.5);
          const lowCoverage = ctx.attributionCoverage !== null && ctx.attributionCoverage < minCov;
          candidates.push({
            ...base,
            // Low attribution coverage means "zero first-party purchases" may be a tracking gap: never auto-act.
            status: lowCoverage ? "recommended" : status,
            action: "pause",
            before_value: { status: "ACTIVE" },
            after_value: { status: "PAUSED" },
            evidence: { ...evidence, spend_threshold_cents: spendFloor, min_days: minDays },
            reason: lowCoverage
              ? `No first-party purchases after ${age}d and spend above threshold, but attribution coverage is low; review before pausing.`
              : `No first-party purchases after ${age}d with spend above ${spendFloor} (minor units).`,
          });
          break;
        }
        case "pause_high_cpa": {
          const minDays = num(c.min_days, 3);
          const multiple = num(c.cpa_multiple, 2.5);
          if (age < minDays || o.stripe_purchases === 0 || !rule.target_cpa_cents) break;
          if (o.spend_cents < num(c.min_spend_cents, 0)) break;
          const cpaCents = Math.round(o.spend_cents / o.stripe_purchases);
          if (cpaCents <= rule.target_cpa_cents * multiple) break;
          candidates.push({
            ...base,
            action: "pause",
            before_value: { status: "ACTIVE" },
            after_value: { status: "PAUSED" },
            evidence: { ...evidence, stripe_cpa_cents: cpaCents, cpa_multiple: multiple },
            reason: `First-party CPA ${cpaCents} is above ${multiple}x target (${rule.target_cpa_cents}).`,
          });
          break;
        }
        case "scale_winner": {
          const minPurchases = num(c.min_purchases, 3);
          const windowDays = num(c.window_days, 3);
          const pct = Math.min(Math.max(num(c.increase_pct, 20), 1), 50);
          if (ctx.seasonEndDate) {
            const stopBefore = num(c.stop_scaling_days_before_season_end, 1);
            const stopDate = new Date(Date.parse(`${ctx.seasonEndDate}T00:00:00Z`) - stopBefore * 86_400_000).toISOString().slice(0, 10);
            if (todayIso >= stopDate) {
              skipped.push({ rule_id: rule.id, object_meta_id: o.meta_id, reason: `Season ends ${ctx.seasonEndDate}; scaling stopped.` });
              break;
            }
          }
          if (!o.daily_budget_cents) {
            skipped.push({ rule_id: rule.id, object_meta_id: o.meta_id, reason: "No daily budget on this object (lifetime or CBO budget)." });
            break;
          }
          if (age < windowDays) break; // needs a complete reporting window
          if (o.stripe_purchases < minPurchases || !rule.target_cpa_cents) break;
          const cpaCents = Math.round(o.spend_cents / o.stripe_purchases);
          if (cpaCents > rule.target_cpa_cents) break;
          // Only add budget where the ad set already spends what it has. If it can't spend today's
          // budget, a bigger one changes nothing.
          const minUtil = Math.min(Math.max(num(c.min_budget_utilization, 0), 0), 1);
          if (minUtil > 0) {
            const lastDay = o.last_day_spend_cents ?? null;
            if (lastDay === null || lastDay < o.daily_budget_cents * minUtil) {
              skipped.push({
                rule_id: rule.id,
                object_meta_id: o.meta_id,
                reason: `Spent ${lastDay ?? 0} of ${o.daily_budget_cents} yesterday (needs ${Math.round(minUtil * 100)}%). More budget wouldn't be used.`,
              });
              break;
            }
          }
          const cap = rule.budget_cap_cents ?? o.daily_budget_cents;
          const next = Math.min(Math.round(o.daily_budget_cents * (1 + pct / 100)), cap);
          if (next <= o.daily_budget_cents) {
            skipped.push({ rule_id: rule.id, object_meta_id: o.meta_id, reason: "Already at budget cap." });
            break;
          }
          candidates.push({
            ...base,
            action: "set_daily_budget",
            before_value: { daily_budget_cents: o.daily_budget_cents },
            after_value: { daily_budget_cents: next },
            evidence: { ...evidence, stripe_cpa_cents: cpaCents, increase_pct: pct, cap_cents: cap, window_days: windowDays, last_day_spend_cents: o.last_day_spend_cents ?? null, min_budget_utilization: minUtil },
            reason: `${o.stripe_purchases} first-party purchases at CPA ${cpaCents} <= target ${rule.target_cpa_cents}; +${pct}% budget.`,
          });
          break;
        }
        case "season_end_pause": {
          const pauseAt = typeof c.pause_at === "string" ? c.pause_at : ctx.seasonEndDate;
          if (!pauseAt) break;
          if (ctx.now.toISOString() < (pauseAt.length === 10 ? `${pauseAt}T00:00:00Z` : pauseAt)) break;
          candidates.push({
            ...base,
            action: "pause",
            before_value: { status: "ACTIVE" },
            after_value: { status: "PAUSED" },
            evidence: { ...evidence, pause_at: pauseAt },
            reason: `Seasonal flight ended (${pauseAt}).`,
          });
          break;
        }
      }
    }
  }

  // ---- Guards: conflicts, duplicate lock, cooldowns, daily caps, account budget cap ----
  const byObject = new Map<string, ProposedAction[]>();
  for (const a of candidates) {
    const list = byObject.get(a.object_meta_id) ?? [];
    list.push(a);
    byObject.set(a.object_meta_id, list);
  }
  const resolved: ProposedAction[] = [];
  for (const [objectId, list] of byObject) {
    // Pause beats scale; among duplicates keep the first.
    const pause = list.find((a) => a.action === "pause");
    const chosen = pause ?? list[0];
    for (const a of list) {
      if (a !== chosen) skipped.push({ rule_id: a.rule_id, object_meta_id: objectId, reason: "Conflicting rule on same object; pause takes precedence." });
    }
    resolved.push(chosen);
  }

  const out: ProposedAction[] = [];
  let actionsToday = ctx.actionsToday;
  let accountBudget = ctx.currentAccountDailyBudgetCents;
  const ruleCooldown = new Map(rules.map((r) => [r.id, r.cooldown_hours]));
  // Pauses first so they are never starved by scale actions under the daily cap.
  resolved.sort((a, b) => (a.action === "pause" ? 0 : 1) - (b.action === "pause" ? 0 : 1));
  for (const a of resolved) {
    if (ctx.openActionObjectIds.has(a.object_meta_id)) {
      skipped.push({ rule_id: a.rule_id, object_meta_id: a.object_meta_id, reason: "An open action already exists for this object." });
      continue;
    }
    const cooldownMs = (ruleCooldown.get(a.rule_id) ?? 24) * 3_600_000;
    const recent = ctx.recentActions.find(
      (r) => r.object_meta_id === a.object_meta_id && ["executed", "approved", "executing"].includes(r.status) &&
        ctx.now.getTime() - Date.parse(r.created_at) < cooldownMs,
    );
    if (recent) {
      skipped.push({ rule_id: a.rule_id, object_meta_id: a.object_meta_id, reason: "Cooldown active for this object." });
      continue;
    }
    let delta = 0;
    if (a.action === "set_daily_budget") {
      delta = Number(a.after_value.daily_budget_cents) - Number(a.before_value.daily_budget_cents);
      if (ctx.accountDailyCapCents !== null && accountBudget + delta > ctx.accountDailyCapCents) {
        // Use whatever room is left under the cap, if any.
        const room = ctx.accountDailyCapCents - accountBudget;
        if (room < 100) {
          skipped.push({ rule_id: a.rule_id, object_meta_id: a.object_meta_id, reason: "Would exceed the account daily budget cap." });
          continue;
        }
        const before = Number(a.before_value.daily_budget_cents);
        a.after_value = { daily_budget_cents: before + room };
        a.evidence = { ...a.evidence, clamped_to_account_cap_cents: ctx.accountDailyCapCents };
        a.reason = `${a.reason} Limited to the account daily cap.`;
        delta = room;
      }
    }
    if (a.status !== "recommended") {
      if (actionsToday >= ctx.maxActionsPerDay) {
        skipped.push({ rule_id: a.rule_id, object_meta_id: a.object_meta_id, reason: "Daily action limit reached." });
        continue;
      }
      actionsToday++;
    }
    accountBudget += delta;
    out.push(a);
  }
  return { actions: out, skipped, blocked: null };
}
