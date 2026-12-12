import { RULE_DEFAULTS, ruleReadiness, type Rule } from "../_shared/core/automation.ts";
import { evaluateSite, executeAction, rollbackAction } from "../_shared/automationRunner.ts";
import { audit, must } from "../_shared/db.ts";
import { HttpError, oneOf, optBool, optInt, optString, reqString } from "../_shared/http.ts";
import type { Router } from "./router.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

const KINDS = ["pause_no_purchases", "pause_high_cpa", "scale_winner", "season_end_pause"] as const;
const LEVELS = ["ad", "adset", "campaign"] as const;

function ruleFields(b: AnyObj): AnyObj {
  const out: AnyObj = {};
  const name = optString(b, "name", 120); if (name) out.name = name;
  const kind = oneOf(b, "kind", KINDS); if (kind) out.kind = kind;
  const lvl = oneOf(b, "scope_level", LEVELS); if (lvl) out.scope_level = lvl;
  if (Array.isArray(b.scope_meta_ids)) out.scope_meta_ids = (b.scope_meta_ids as unknown[]).filter((x): x is string => typeof x === "string" && /^\d{5,25}$/.test(x)).slice(0, 200);
  const en = optBool(b, "enabled"); if (en !== undefined) out.enabled = en;
  const tc = optInt(b, "target_cpa_cents", 1, 100_000_000); if (tc !== undefined) out.target_cpa_cents = tc;
  const bc = optInt(b, "budget_cap_cents", 100, 100_000_000); if (bc !== undefined) out.budget_cap_cents = bc;
  const cd = optInt(b, "cooldown_hours", 1, 720); if (cd !== undefined && cd !== null) out.cooldown_hours = cd;
  const ra = optBool(b, "require_approval"); if (ra !== undefined) out.require_approval = ra;
  const dr = optBool(b, "dry_run"); if (dr !== undefined) out.dry_run = dr;
  if (b.conditions !== undefined) {
    if (typeof b.conditions !== "object" || b.conditions === null || Array.isArray(b.conditions)) throw new HttpError(400, "invalid_input", "conditions must be an object.");
    const clean: AnyObj = {};
    for (const [k, v] of Object.entries(b.conditions as AnyObj)) {
      if (!/^[a-z_]{1,60}$/.test(k)) continue;
      if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e9) clean[k] = v;
      else if (typeof v === "string" && v.length <= 40) clean[k] = v;
    }
    out.conditions = clean;
  }
  return out;
}

export function registerAutomationRoutes(r: Router): void {
  r.add("GET", "/automation/rules", async (c) => {
    const site = await c.site();
    const rules = must(await c.db.from("metaadz_automation_rules").select("*").eq("site_id", site.id).order("created_at"), "loading rules") as Rule[];
    return { rules: rules.map((rl) => ({ ...rl, readiness: ruleReadiness(rl) })), defaults: RULE_DEFAULTS };
  });

  r.add("POST", "/automation/rules", async (c) => {
    const site = await c.site();
    const f = ruleFields(c.body);
    if (!f.kind) throw new HttpError(400, "invalid_input", "kind is required.");
    f.name ??= reqString(c.body, "name", 120);
    // New rules always start in dry run; switching to live is an explicit edit.
    const row = must(await c.db.from("metaadz_automation_rules").insert({ owner_id: c.userId, site_id: site.id, ...f, dry_run: true }).select("*").single(), "saving rule");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /automation/rules", action: "create_rule", target: (row as AnyObj).id, detail: f });
    return row;
  });

  r.add("PATCH", "/automation/rules/:id", async (c) => {
    const site = await c.site();
    const f = ruleFields(c.body);
    const existing = must(await c.db.from("metaadz_automation_rules").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading rule") as Rule | null;
    if (!existing) throw new HttpError(404, "not_found", "Rule not found.");
    const merged = { ...existing, ...f } as Rule;
    if (f.dry_run === false) {
      const problems = ruleReadiness(merged);
      if (problems.length) throw new HttpError(422, "rule_not_ready", problems.join(" "));
    }
    const row = must(await c.db.from("metaadz_automation_rules").update(f).eq("id", existing.id).select("*").single(), "saving rule");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "PATCH /automation/rules/:id", action: "update_rule", target: existing.id, detail: f });
    return row;
  });

  r.add("DELETE", "/automation/rules/:id", async (c) => {
    const site = await c.site();
    must(await c.db.from("metaadz_automation_rules").delete().eq("id", c.params.id).eq("site_id", site.id), "deleting rule");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "DELETE /automation/rules/:id", action: "delete_rule", target: c.params.id });
    return { ok: true };
  });

  r.add("POST", "/automation/evaluate", async (c) => {
    const site = await c.site();
    const res = await evaluateSite(c.db, site, c.actor);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /automation/evaluate", action: "evaluate", detail: { created: res.created.length, blocked: res.blocked } });
    return res;
  });

  r.add("GET", "/automation/actions", async (c) => {
    const site = await c.site();
    let q = c.db.from("metaadz_automation_actions").select("*, automation_rules:metaadz_automation_rules(name, kind)").eq("site_id", site.id).order("created_at", { ascending: false }).limit(200);
    const status = c.url.searchParams.get("status");
    if (status) q = q.in("status", status.split(","));
    return must(await q, "loading actions");
  });

  const loadAction = async (c: Parameters<Parameters<Router["add"]>[2]>[0]) => {
    const site = await c.site();
    const a = must(await c.db.from("metaadz_automation_actions").select("*").eq("id", c.params.id).eq("site_id", site.id).maybeSingle(), "loading action") as AnyObj | null;
    if (!a) throw new HttpError(404, "not_found", "Action not found.");
    return { site, a };
  };

  r.add("POST", "/automation/actions/:id/approve", async (c) => {
    const { site, a } = await loadAction(c);
    if (!["pending_approval", "recommended"].includes(a.status)) throw new HttpError(409, "not_pending", `Action is ${a.status}.`);
    if (a.action === "activate" || a.action === "set_daily_budget") {
      if (c.body.confirm !== true) throw new HttpError(428, "confirmation_required", "Confirm to change spend.");
    }
    await c.db.from("metaadz_automation_actions").update({ status: "approved", decided_at: new Date().toISOString(), actor: c.actor }).eq("id", a.id);
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /automation/actions/:id/approve", action: "approve_action", target: a.id });
    return executeAction(c.db, site, { ...a, status: "approved" }, c.actor);
  });

  r.add("POST", "/automation/actions/:id/reject", async (c) => {
    const { site, a } = await loadAction(c);
    if (!["pending_approval", "recommended", "approved"].includes(a.status)) throw new HttpError(409, "not_pending", `Action is ${a.status}.`);
    const out = must(await c.db.from("metaadz_automation_actions").update({ status: "rejected", decided_at: new Date().toISOString() }).eq("id", a.id).select("*").single(), "rejecting");
    await audit(c.db, { owner_id: c.userId, site_id: site.id, actor: c.actor, route: "POST /automation/actions/:id/reject", action: "reject_action", target: a.id });
    return out;
  });

  r.add("POST", "/automation/actions/:id/rollback", async (c) => {
    const { site, a } = await loadAction(c);
    if (c.body.confirm !== true) throw new HttpError(428, "confirmation_required", "Confirm to roll back this change.");
    return rollbackAction(c.db, site, a, c.actor);
  });
}
