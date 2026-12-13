// Applies verified Stripe ledger facts to the database, idempotently.
import { hashedEmail } from "./core/capi.ts";
import { parseMetaIdsFromUtm } from "./core/metaMapping.ts";
import { metaEventIdFor, metaEventNameFor } from "./core/stripeEvents.ts";
import { type AdjustmentFact, isAcquisitionKind, type PaymentFact } from "./core/types.ts";
import { UUID } from "./http.ts";
import { type Db, must, type Site } from "./db.ts";

interface AttributionRow {
  id: string;
  meta_ad_id: string | null;
  meta_campaign_id: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  landing_url: string | null;
}

async function resolveAttribution(db: Db, site: Site, fact: PaymentFact): Promise<AttributionRow | null> {
  const cols = "id, meta_ad_id, meta_campaign_id, utm_campaign, utm_term, utm_content, landing_url";
  if (fact.attributionId && UUID.test(fact.attributionId)) {
    const row = must(await db.from("metaadz_visitor_attribution").select(cols).eq("id", fact.attributionId).eq("site_id", site.id).maybeSingle(), "loading attribution");
    if (row) return row as AttributionRow;
  }
  if (fact.anonymousId) {
    const row = must(await db.from("metaadz_visitor_attribution").select(cols).eq("anonymous_id", fact.anonymousId).eq("site_id", site.id).maybeSingle(), "loading attribution");
    if (row) return row as AttributionRow;
  }
  if (fact.userId) {
    const row = must(
      await db.from("metaadz_visitor_attribution").select(cols).eq("user_id", fact.userId).eq("site_id", site.id).order("last_touch_at", { ascending: false }).limit(1).maybeSingle(),
      "loading attribution",
    );
    if (row) return row as AttributionRow;
  }
  return null;
}

export interface IngestResult {
  paymentId: string;
  metaEventId: string | null;
}

export async function ingestPayment(db: Db, site: Site, fact: PaymentFact): Promise<IngestResult> {
  const attr = await resolveAttribution(db, site, fact);
  const ids = attr ? parseMetaIdsFromUtm(attr) : {};
  const row = {
    owner_id: site.owner_id,
    site_id: site.id,
    ledger_key: fact.ledgerKey,
    kind: fact.kind,
    stripe_checkout_session_id: fact.checkoutSessionId ?? null,
    stripe_payment_intent_id: fact.paymentIntentId ?? null,
    stripe_invoice_id: fact.invoiceId ?? null,
    stripe_subscription_id: fact.subscriptionId ?? null,
    stripe_customer_id: fact.customerId ?? null,
    stripe_charge_id: fact.chargeId ?? null,
    user_id: fact.userId ?? null,
    amount_cents: fact.amountCents,
    currency: fact.currency,
    paid_at: fact.paidAt,
    status: "paid",
    is_acquisition: isAcquisitionKind(fact.kind, site.conversion_definition),
    attribution_id: attr?.id ?? null,
    meta_ad_id: attr?.meta_ad_id ?? ids.adId ?? null,
    meta_campaign_id: attr?.meta_campaign_id ?? ids.campaignId ?? null,
    event_source_url: fact.eventSourceUrl ?? attr?.landing_url ?? `https://${site.domain}/`,
    customer_email_sha256: fact.email ? await hashedEmail(fact.email) : null,
    livemode: fact.livemode,
  };

  // Merge with an existing row (e.g. subscription checkout + first invoice share a ledger key):
  // keep existing non-null values, fill in what's new.
  const existing = must(
    await db.from("metaadz_payments").select("*").eq("site_id", site.id).eq("ledger_key", fact.ledgerKey).maybeSingle(),
    "loading payment",
  ) as Record<string, unknown> | null;
  let paymentId: string;
  if (existing) {
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (v !== null && (existing[k] === null || existing[k] === undefined)) patch[k] = v;
    }
    if (Object.keys(patch).length > 0) must(await db.from("metaadz_payments").update(patch).eq("id", existing.id as string), "updating payment");
    paymentId = existing.id as string;
  } else {
    const ins = await db.from("metaadz_payments").insert(row).select("id").single();
    if (ins.error?.code === "23505") {
      // Concurrent delivery of a sibling event won the race; re-read.
      const again = must(await db.from("metaadz_payments").select("id").eq("site_id", site.id).eq("ledger_key", fact.ledgerKey).single(), "re-reading payment") as { id: string };
      paymentId = again.id;
    } else {
      paymentId = (must(ins, "inserting payment") as { id: string }).id;
    }
  }

  // Queue the Meta CAPI event (unique per site+event_name+event_id, so retries never duplicate).
  const shouldSend = site.capi_enabled &&
    (row.is_acquisition || (fact.kind === "subscription_renewal" && site.send_capi_for_renewals));
  if (!shouldSend) return { paymentId, metaEventId: null };
  const eventId = metaEventIdFor(fact);
  const eventName = metaEventNameFor(fact.kind);
  const q = await db.from("metaadz_meta_events").upsert(
    {
      owner_id: site.owner_id,
      site_id: site.id,
      event_id: eventId,
      payment_id: paymentId,
      event_name: eventName,
      event_time: fact.paidAt,
      value_cents: fact.amountCents,
      currency: fact.currency,
      status: "queued",
      test_event_code: site.capi_test_event_code,
    },
    { onConflict: "site_id,event_name,event_id", ignoreDuplicates: true },
  ).select("id");
  must(q, "queueing CAPI event");
  const queued = (q.data ?? []) as Array<{ id: string }>;
  return { paymentId, metaEventId: queued[0]?.id ?? null };
}

export async function ingestAdjustment(db: Db, site: Site, fact: AdjustmentFact): Promise<string | null> {
  let payment: { id: string; amount_cents: number; refunded_cents: number } | null = null;
  const cols = "id, amount_cents, refunded_cents";
  if (fact.paymentIntentId) {
    payment = must(await db.from("metaadz_payments").select(cols).eq("site_id", site.id).eq("stripe_payment_intent_id", fact.paymentIntentId).limit(1).maybeSingle(), "finding payment");
  }
  if (!payment && fact.chargeId) {
    payment = must(await db.from("metaadz_payments").select(cols).eq("site_id", site.id).eq("stripe_charge_id", fact.chargeId).limit(1).maybeSingle(), "finding payment");
  }
  const ins = await db.from("metaadz_payment_adjustments").insert({
    owner_id: site.owner_id,
    site_id: site.id,
    payment_id: payment?.id ?? null,
    kind: fact.kind,
    stripe_object_id: fact.stripeObjectId,
    amount_cents: fact.amountCents,
    currency: fact.currency,
    occurred_at: fact.occurredAt,
  });
  if (ins.error && ins.error.code !== "23505") must(ins, "recording adjustment");
  if (!payment) return null;

  const patch: Record<string, unknown> = {};
  if (fact.kind === "refund") {
    const refunded = fact.cumulativeRefundedCents ?? payment.refunded_cents + fact.amountCents;
    patch.refunded_cents = refunded;
    patch.status = refunded >= payment.amount_cents ? "refunded" : "partially_refunded";
    if (fact.chargeId) patch.stripe_charge_id = fact.chargeId;
  } else if (fact.kind === "dispute_opened") {
    patch.status = "disputed";
    patch.disputed_cents = fact.amountCents;
  } else if (fact.kind === "dispute_won") {
    patch.status = "paid";
    patch.disputed_cents = 0;
  } else if (fact.kind === "dispute_lost") {
    patch.status = "disputed";
    patch.disputed_cents = fact.amountCents;
  }
  must(await db.from("metaadz_payments").update(patch).eq("id", payment.id), "updating payment status");
  return payment.id;
}
