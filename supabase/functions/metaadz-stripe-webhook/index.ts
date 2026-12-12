// POST /functions/v1/metaadz-stripe-webhook?site=<site_id>
// Verifies the Stripe-Signature, records the event idempotently, updates the payment ledger and
// queues the Meta CAPI Purchase. Never trusts the browser: this is the only path that creates purchases.
import { verifyStripeSignature } from "../_shared/core/stripeSignature.ts";
import { stripeEventToFact } from "../_shared/core/stripeEvents.ts";
import { sendMetaEvents } from "../_shared/capiSender.ts";
import { adminClient, must, siteById } from "../_shared/db.ts";
import { optionalEnv } from "../_shared/env.ts";
import { ingestAdjustment, ingestPayment } from "../_shared/ingest.ts";
import { UUID } from "../_shared/http.ts";
import { assetFor, getSecret } from "../_shared/secrets.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const text = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return text(405, "method not allowed");
  const siteId = new URL(req.url).searchParams.get("site");
  if (!siteId || !UUID.test(siteId)) return text(400, "missing ?site=<site_id>");
  const db = adminClient();
  const site = await siteById(db, siteId);
  if (!site) return text(404, "unknown site");

  const raw = await req.text();
  const asset = await assetFor(db, site.id, "stripe");
  const secrets = [
    asset ? await getSecret(db, asset.id, "stripe_webhook_secret") : null,
    site.is_primary ? optionalEnv("METAADZ_STRIPE_WEBHOOK_SECRET") ?? null : null,
  ].filter((s): s is string => !!s);
  if (secrets.length === 0) return text(503, "webhook secret not configured for this site");
  const sig = await verifyStripeSignature(raw, req.headers.get("stripe-signature"), secrets);
  if (!sig.ok) {
    console.warn("stripe signature rejected", sig.reason);
    return text(400, `signature: ${sig.reason}`);
  }

  // deno-lint-ignore no-explicit-any
  const event = JSON.parse(raw) as any;
  const fact = stripeEventToFact(event);
  const objectId = event?.data?.object?.id ?? null;

  // Idempotency: one row per Stripe event id. Already processed => acknowledge.
  const ins = await db.from("metaadz_stripe_events").insert({
    owner_id: site.owner_id, site_id: site.id, stripe_event_id: event.id, type: event.type, object_id: objectId, livemode: !!event.livemode,
  }).select("id").single();
  let rowId: string;
  if (ins.error?.code === "23505") {
    const prev = must(await db.from("metaadz_stripe_events").select("id, status, site_id").eq("stripe_event_id", event.id).single(), "loading event") as { id: string; status: string; site_id: string };
    if (prev.site_id !== site.id) return text(409, "event belongs to a different site");
    if (prev.status === "processed" || prev.status === "ignored") return text(200, "duplicate");
    rowId = prev.id; // previously errored: reprocess (ledger writes are idempotent)
  } else {
    rowId = (must(ins, "recording event") as { id: string }).id;
  }

  try {
    let queued: string | null = null;
    if (fact.type === "payment") {
      const r = await ingestPayment(db, site, fact);
      queued = r.metaEventId;
    } else if (fact.type === "adjustment") {
      await ingestAdjustment(db, site, fact);
    }
    await db.from("metaadz_stripe_events").update({
      status: fact.type === "ignore" ? "ignored" : "processed",
      error: fact.type === "ignore" ? fact.reason : null,
      processed_at: new Date().toISOString(),
    }).eq("id", rowId);

    if (queued) {
      const send = sendMetaEvents(db, { eventIds: [queued] }).catch((e) => console.error("capi send", e));
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(send);
      else await send;
    }
    return text(200, "ok");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("metaadz_stripe_events").update({ status: "error", error: msg }).eq("id", rowId);
    // 500 makes Stripe retry with backoff.
    return text(500, "processing error");
  }
});
