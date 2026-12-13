// Hands-free (automation mode "auto"): publishes waiting ad drafts and switches them on, without a tap, while the
// account daily cap, the kill switch and the automation rules (e.g. pause after $25 with no sale) still apply.
import { audit, type Db, must, ownerSettings, raiseAlert, type Site } from "./db.ts";
import { applyObjectChange, publishDraft } from "./publisher.ts";

// deno-lint-ignore no-explicit-any
type AnyObj = Record<string, any>;

export async function runHandsFree(db: Db, site: Site): Promise<AnyObj> {
  const settings = await ownerSettings(db, site.owner_id);
  if (settings.automation_mode !== "auto") return { skipped: "off" };
  if (settings.kill_switch) return { skipped: "kill_switch" };
  const cap = settings.account_daily_budget_cap_cents;
  if (!cap) return { skipped: "no_cap" };

  const objects = must(await db.from("metaadz_meta_objects").select("meta_id, level, status, daily_budget_cents").eq("site_id", site.id), "loading objects") as AnyObj[];
  let active = objects.filter((o) => o.status === "ACTIVE" && o.level !== "ad" && o.daily_budget_cents).reduce((a, o) => a + Number(o.daily_budget_cents), 0);
  const drafts = must(await db.from("metaadz_ad_drafts").select("*").eq("site_id", site.id).in("status", ["draft", "validated", "published_paused"]).order("created_at"), "loading drafts") as AnyObj[];

  const out: AnyObj[] = [];
  for (const d of drafts) {
    const budget = Number(d.daily_budget_cents);
    if (active + budget > cap) {
      out.push({ draft: d.id, skipped: "over_daily_cap" });
      continue;
    }
    try {
      // The owner turned on Hands-free, which approves the ad's creative for them.
      if (d.creative_id) await db.from("metaadz_creative_drafts").update({ status: "approved", approved_at: new Date().toISOString() }).eq("id", d.creative_id).neq("status", "approved");
      const ids = d.status === "published_paused" && d.meta_ad_id
        ? { meta_campaign_id: d.meta_campaign_id, meta_adset_id: d.meta_adset_id, meta_ad_id: d.meta_ad_id }
        : await publishDraft(db, site, settings, d.id, "hands_free");
      for (const metaId of [ids.meta_ad_id, ids.meta_adset_id, ids.meta_campaign_id]) {
        if (!metaId) continue;
        const r = await applyObjectChange(db, site, metaId, { status: "ACTIVE" });
        await db.from("metaadz_automation_actions").insert({
          owner_id: site.owner_id, site_id: site.id, action: "activate", object_level: "manual", object_meta_id: metaId, object_name: d.name,
          before_value: r.before, after_value: r.after, actor: "hands_free", status: "executed", reason: "Hands-free: new ad switched on", executed_at: new Date().toISOString(),
        });
      }
      await db.from("metaadz_ad_drafts").update({ status: "live" }).eq("id", d.id);
      await audit(db, { owner_id: site.owner_id, site_id: site.id, actor: "hands_free", route: "cron.hands_free", action: "go_live", target: ids.meta_ad_id, detail: ids });
      await raiseAlert(db, {
        owner_id: site.owner_id, site_id: site.id, severity: "info", kind: "ad_live",
        title: `“${d.name}” is live`, body: `Switched on at $${(budget / 100).toFixed(2)}/day. Meta reviews new ads before they start delivering.`,
        dedupe_key: `ad_live:${d.id}`,
      });
      active += budget;
      out.push({ draft: d.id, live: ids.meta_ad_id });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      out.push({ draft: d.id, error: msg });
      await raiseAlert(db, { owner_id: site.owner_id, site_id: site.id, severity: "critical", kind: "hands_free_failed", title: `Couldn't put “${d.name}” live`, body: msg, dedupe_key: `hands_free_failed:${d.id}` });
      // A repeat failure keeps the open alert; show its latest reason.
      await db.from("metaadz_alerts").update({ body: msg }).eq("dedupe_key", `hands_free_failed:${d.id}`).is("acknowledged_at", null);
    }
  }
  return { cap_cents: cap, active_cents: active, drafts: out };
}
