// Runs deterministic rules for a site, records proposed actions, executes approved ones.
import { type Context, evaluateRules, type ObjectState, type Rule } from "./core/automation.ts";
import { effectiveDailyCap, hasEconomics, metaProfit, type UnitEconomics } from "./core/economics.ts";
import { audit, type Db, must, ownerSettings, raiseAlert, type Site } from "./db.ts";
import { HttpError } from "./http.ts";
import { applyObjectChange } from "./publisher.ts";
import { buildSummary, objectRollup } from "./reporting.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

const OPEN = ["recommended", "pending_approval", "approved", "executing"];

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export async function evaluateSite(db: Db, site: Site, actor = "automation"): Promise<AnyObj> {
  const settings = await ownerSettings(db, site.owner_id);
  const rules = must(await db.from("metaadz_automation_rules").select("*").eq("site_id", site.id), "loading rules") as Rule[];
  const run = must(await db.from("metaadz_sync_runs").insert({ owner_id: site.owner_id, site_id: site.id, kind: "automation" }).select("id").single(), "starting run") as { id: string };

  // Window: last 14 days (rules use first_delivery_date + their own minimums inside it).
  const from = isoDay(-13), to = isoDay(0);
  const rollup = await objectRollup(db, site, from, to);
  const { summary, rows } = await buildSummary(db, site, isoDay(-6), to);
  // Yesterday's spend per object: scaling only adds budget where the current budget gets used.
  const yesterday = isoDay(-1);
  const lastDay = await objectRollup(db, site, yesterday, yesterday);
  // Boost window: the higher cap applies only while the last 3 days of Meta-attributed orders made a profit.
  const econ = (site.unit_economics ?? {}) as UnitEconomics;
  const profitFrom = isoDay(-2);
  const recentProfit = hasEconomics(econ)
    ? metaProfit(
      rows.payments.filter((p) => p.paid_at.slice(0, 10) >= profitFrom && p.currency.toLowerCase() === site.currency.toLowerCase()),
      rows.insights.filter((r) => r.date >= profitFrom).reduce((a, r) => a + r.spend_cents, 0),
      econ,
    )
    : null;
  const cap = effectiveDailyCap(settings, to, recentProfit);
  const objects = must(await db.from("metaadz_meta_objects").select("meta_id, level, name, status, daily_budget_cents").eq("site_id", site.id), "loading objects") as AnyObj[];
  const states: ObjectState[] = objects.map((o) => {
    const m = rollup.get(o.meta_id);
    return {
      meta_id: o.meta_id, level: o.level, name: o.name, status: o.status, daily_budget_cents: o.daily_budget_cents,
      spend_cents: m?.spend_cents ?? 0, stripe_purchases: m?.stripe_purchases ?? 0, stripe_revenue_cents: m?.stripe_revenue_cents ?? 0,
      meta_purchases: m?.meta_purchases ?? 0, first_delivery_date: m?.first_delivery_date ?? null, days_with_delivery: m?.days_with_delivery ?? 0,
      last_day_spend_cents: lastDay.get(o.meta_id)?.spend_cents ?? 0,
    };
  });
  const lastSync = must(await db.from("metaadz_insights_daily").select("fetched_at").eq("site_id", site.id).order("fetched_at", { ascending: false }).limit(1).maybeSingle(), "loading freshness") as { fetched_at: string } | null;
  const recent = must(await db.from("metaadz_automation_actions").select("object_meta_id, created_at, status").eq("site_id", site.id).gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString()), "loading recent actions") as AnyObj[];
  const startOfDay = `${isoDay(0)}T00:00:00Z`;
  const actionsToday = must(await db.from("metaadz_automation_actions").select("id", { count: "exact", head: false }).eq("owner_id", site.owner_id).gte("created_at", startOfDay).in("status", ["approved", "executing", "executed", "pending_approval"]), "counting actions") as AnyObj[];
  const activeBudget = states.filter((s) => s.status === "ACTIVE" && s.level !== "ad" && s.daily_budget_cents).reduce((a, s) => a + (s.daily_budget_cents ?? 0), 0);

  const ctx: Context = {
    now: new Date(),
    ownerMode: settings.automation_mode,
    killSwitch: settings.kill_switch,
    insightsFetchedAt: lastSync ? new Date(lastSync.fetched_at) : null,
    staleInsightsHours: settings.stale_insights_hours,
    recentActions: recent as Context["recentActions"],
    openActionObjectIds: new Set(recent.filter((r) => OPEN.includes(r.status)).map((r) => r.object_meta_id)),
    actionsToday: actionsToday.length,
    maxActionsPerDay: settings.max_actions_per_day,
    accountDailyCapCents: cap.cap_cents,
    currentAccountDailyBudgetCents: activeBudget,
    seasonEndDate: site.season_end_date,
    attributionCoverage: summary.attribution_coverage.ratio,
  };
  const evaluation = evaluateRules(rules, states, ctx);

  const created: AnyObj[] = [];
  for (const a of evaluation.actions) {
    const ins = await db.from("metaadz_automation_actions").insert({
      owner_id: site.owner_id, site_id: site.id, rule_id: a.rule_id, action: a.action, object_level: a.object_level,
      object_meta_id: a.object_meta_id, object_name: a.object_name, before_value: a.before_value, after_value: a.after_value,
      evidence: a.evidence, reason: a.reason, actor, status: a.status,
    }).select("*").single();
    if (ins.error?.code === "23505") continue; // duplicate-action lock
    created.push(must(ins, "recording action") as AnyObj);
  }
  for (const action of created.filter((a) => a.status === "approved")) {
    await executeAction(db, site, action, "automation");
  }
  const pending = created.filter((a) => a.status === "pending_approval").length;
  if (pending > 0) {
    await raiseAlert(db, {
      owner_id: site.owner_id, site_id: site.id, severity: "info", kind: "approval_needed",
      title: `${pending} automation action${pending > 1 ? "s" : ""} waiting for approval`,
      body: "Open Automation to review the evidence and approve or reject.",
      dedupe_key: `approval_needed:${site.id}`,
    });
  }
  await db.from("metaadz_sync_runs").update({ status: "ok", rows_written: created.length, finished_at: new Date().toISOString(), detail: JSON.stringify({ blocked: evaluation.blocked, cap, recent_profit: recentProfit }) }).eq("id", run.id);
  return { created, skipped: evaluation.skipped, blocked: evaluation.blocked, cap, recent_profit: recentProfit };
}

export async function executeAction(db: Db, site: Site, action: AnyObj, actor: string): Promise<AnyObj> {
  const settings = await ownerSettings(db, site.owner_id);
  if (settings.kill_switch) {
    await db.from("metaadz_automation_actions").update({ status: "superseded", error: "Kill switch on" }).eq("id", action.id);
    throw new HttpError(409, "kill_switch", "Kill switch is on.");
  }
  const claim = must(await db.from("metaadz_automation_actions").update({ status: "executing" }).eq("id", action.id).in("status", ["approved", "pending_approval", "recommended"]).select("id"), "claiming action") as AnyObj[];
  if (claim.length === 0) throw new HttpError(409, "action_not_open", "This action was already handled.");
  try {
    const change = action.action === "pause" ? { status: "PAUSED" as const }
      : action.action === "activate" ? { status: "ACTIVE" as const }
      : { daily_budget_cents: Number(action.after_value?.daily_budget_cents) };
    const result = await applyObjectChange(db, site, action.object_meta_id, change);
    const updated = must(await db.from("metaadz_automation_actions").update({ status: "executed", result, executed_at: new Date().toISOString() }).eq("id", action.id).select("*").single(), "saving result") as AnyObj;
    await audit(db, { owner_id: site.owner_id, site_id: site.id, actor, route: "automation.execute", action: action.action, target: action.object_meta_id, detail: { before: action.before_value, after: action.after_value, evidence: action.evidence } });
    return updated;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("metaadz_automation_actions").update({ status: "failed", error: msg }).eq("id", action.id);
    if (settings.notify_on_failed_actions) {
      await raiseAlert(db, { owner_id: site.owner_id, site_id: site.id, severity: "critical", kind: "action_failed", title: `Couldn't ${action.action.replace("_", " ")} ${action.object_name ?? action.object_meta_id}`, body: msg });
    }
    throw e;
  }
}

export async function rollbackAction(db: Db, site: Site, action: AnyObj, actor: string): Promise<AnyObj> {
  if (action.status !== "executed") throw new HttpError(409, "not_executed", "Only executed actions can be rolled back.");
  const before = action.before_value ?? {};
  const change = before.status ? { status: before.status as "ACTIVE" | "PAUSED" } : { daily_budget_cents: Number(before.daily_budget_cents) };
  const result = await applyObjectChange(db, site, action.object_meta_id, change);
  const updated = must(await db.from("metaadz_automation_actions").update({ status: "rolled_back", result: { ...action.result, rollback: result } }).eq("id", action.id).select("*").single(), "saving rollback") as AnyObj;
  await audit(db, { owner_id: site.owner_id, site_id: site.id, actor, route: "POST /automation/actions/:id/rollback", action: "rollback", target: action.object_meta_id, detail: { restored: before } });
  return updated;
}
