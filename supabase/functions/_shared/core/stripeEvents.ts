// Maps verified Stripe webhook events to ledger facts. Pure: no I/O.
// Handles both pre-2025 ("invoice.subscription") and 2025+ ("invoice.parent.subscription_details") shapes.
import type { AdjustmentFact, LedgerFact, PaymentFact } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

export const HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "invoice.paid",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
] as const;

function idOf(v: unknown): string | undefined {
  if (!v) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "object" && v !== null && typeof (v as Obj).id === "string") return (v as Obj).id;
  return undefined;
}

function iso(seconds: number | undefined | null): string {
  return new Date((seconds ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function attributionFrom(meta: Obj | undefined | null): Pick<PaymentFact, "attributionId" | "anonymousId" | "eventSourceUrl" | "clientUserAgent"> {
  const m = meta ?? {};
  return {
    attributionId: str(m.attribution_id),
    anonymousId: str(m.anonymous_id),
    eventSourceUrl: str(m.event_source_url),
    clientUserAgent: str(m.client_user_agent),
  };
}

function fromCheckoutSession(s: Obj, livemode: boolean, eventCreated: number): LedgerFact {
  if (s.payment_status !== "paid") {
    return { type: "ignore", reason: `checkout payment_status=${s.payment_status}` };
  }
  const subscriptionId = idOf(s.subscription);
  const isSub = s.mode === "subscription";
  if (s.mode !== "payment" && !isSub) return { type: "ignore", reason: `checkout mode=${s.mode}` };
  if (isSub && !subscriptionId) return { type: "ignore", reason: "subscription checkout without subscription id" };
  const details = s.customer_details ?? {};
  return {
    type: "payment",
    ledgerKey: isSub ? `subfirst:${subscriptionId}` : `cs:${s.id}`,
    kind: isSub ? "subscription_first" : "one_time",
    amountCents: Number(s.amount_total ?? 0),
    currency: String(s.currency ?? "usd").toLowerCase(),
    paidAt: iso(eventCreated),
    checkoutSessionId: s.id,
    paymentIntentId: idOf(s.payment_intent),
    invoiceId: idOf(s.invoice),
    subscriptionId,
    customerId: idOf(s.customer),
    userId: str(s.client_reference_id) ?? str(s.metadata?.user_id),
    email: str(details.email) ?? str(s.customer_email),
    country: str(details.address?.country),
    postalCode: str(details.address?.postal_code),
    livemode,
    ...attributionFrom(s.metadata),
  };
}

function invoiceSubscriptionId(inv: Obj): string | undefined {
  return idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
}

function invoiceMetadata(inv: Obj): Obj {
  return {
    ...(inv.subscription_details?.metadata ?? {}),
    ...(inv.parent?.subscription_details?.metadata ?? {}),
    ...(inv.metadata ?? {}),
  };
}

function fromInvoice(inv: Obj, livemode: boolean, eventCreated: number): LedgerFact {
  const amount = Number(inv.amount_paid ?? 0);
  if (amount <= 0) return { type: "ignore", reason: "invoice with zero amount_paid (trial or credit)" };
  const subscriptionId = invoiceSubscriptionId(inv);
  if (!subscriptionId) return { type: "ignore", reason: "invoice not tied to a subscription (one-off invoices not tracked)" };
  const first = inv.billing_reason === "subscription_create";
  const meta = invoiceMetadata(inv);
  const paidAtSec = inv.status_transitions?.paid_at ?? eventCreated;
  return {
    type: "payment",
    ledgerKey: first ? `subfirst:${subscriptionId}` : `inv:${inv.id}`,
    kind: first ? "subscription_first" : "subscription_renewal",
    amountCents: amount,
    currency: String(inv.currency ?? "usd").toLowerCase(),
    paidAt: iso(paidAtSec),
    invoiceId: inv.id,
    subscriptionId,
    customerId: idOf(inv.customer),
    chargeId: idOf(inv.charge),
    paymentIntentId: idOf(inv.payment_intent),
    userId: str(meta.user_id),
    email: str(inv.customer_email),
    country: str(inv.customer_address?.country),
    postalCode: str(inv.customer_address?.postal_code),
    livemode,
    ...attributionFrom(meta),
  };
}

function fromChargeRefunded(ch: Obj, eventCreated: number): LedgerFact {
  const refunds: Obj[] = ch.refunds?.data ?? [];
  const latest = refunds.length > 0 ? refunds[0] : undefined;
  const fact: AdjustmentFact = {
    type: "adjustment",
    kind: "refund",
    stripeObjectId: latest?.id ?? `${ch.id}:${ch.amount_refunded}`,
    amountCents: Number(latest?.amount ?? ch.amount_refunded ?? 0),
    currency: String(ch.currency ?? "usd").toLowerCase(),
    chargeId: ch.id,
    paymentIntentId: idOf(ch.payment_intent),
    occurredAt: iso(latest?.created ?? eventCreated),
    cumulativeRefundedCents: Number(ch.amount_refunded ?? 0),
  };
  return fact;
}

function fromDispute(d: Obj, type: string, eventCreated: number): LedgerFact {
  let kind: AdjustmentFact["kind"];
  if (type === "charge.dispute.created") kind = "dispute_opened";
  else if (d.status === "won") kind = "dispute_won";
  else if (d.status === "lost") kind = "dispute_lost";
  else return { type: "ignore", reason: `dispute closed with status=${d.status}` };
  return {
    type: "adjustment",
    kind,
    stripeObjectId: d.id,
    amountCents: Number(d.amount ?? 0),
    currency: String(d.currency ?? "usd").toLowerCase(),
    chargeId: idOf(d.charge),
    paymentIntentId: idOf(d.payment_intent),
    occurredAt: iso(eventCreated),
  };
}

export function stripeEventToFact(event: Obj): LedgerFact {
  const obj: Obj = event?.data?.object ?? {};
  const livemode = Boolean(event.livemode);
  const created = Number(event.created ?? Math.floor(Date.now() / 1000));
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return fromCheckoutSession(obj, livemode, created);
    case "checkout.session.async_payment_failed":
      return { type: "ignore", reason: "async payment failed" };
    case "invoice.paid":
      return fromInvoice(obj, livemode, created);
    case "charge.refunded":
      return fromChargeRefunded(obj, created);
    case "charge.dispute.created":
    case "charge.dispute.closed":
      return fromDispute(obj, event.type, created);
    default:
      return { type: "ignore", reason: `unhandled event type ${event.type}` };
  }
}

/** Stable Meta event_id for a ledger payment. The browser Pixel can reproduce the one-time form
 *  on the thank-you page as `purchase_${CHECKOUT_SESSION_ID}` for deduplication. */
export function metaEventIdFor(fact: Pick<PaymentFact, "kind" | "checkoutSessionId" | "subscriptionId" | "invoiceId" | "ledgerKey">): string {
  if (fact.kind === "one_time" && fact.checkoutSessionId) return `purchase_${fact.checkoutSessionId}`;
  if (fact.kind === "subscription_first" && fact.subscriptionId) return `purchase_${fact.subscriptionId}`;
  if (fact.kind === "subscription_renewal" && fact.invoiceId) return `renewal_${fact.invoiceId}`;
  return `ledger_${fact.ledgerKey.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

export function metaEventNameFor(kind: PaymentFact["kind"]): string {
  return kind === "subscription_renewal" ? "RecurringPayment" : "Purchase";
}
