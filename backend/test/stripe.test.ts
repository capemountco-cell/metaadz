import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyStripeSignature } from "../../supabase/functions/_shared/core/stripeSignature.ts";
import { hmacSha256Hex } from "../../supabase/functions/_shared/core/crypto.ts";
import { metaEventIdFor, stripeEventToFact } from "../../supabase/functions/_shared/core/stripeEvents.ts";

const secret = "whsec_test_123";
const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });

test("valid Stripe signature verifies", async () => {
  const t = 1_765_000_000;
  const sig = await hmacSha256Hex(secret, `${t}.${body}`);
  const r = await verifyStripeSignature(body, `t=${t},v1=${sig}`, [secret], t + 10);
  assert.equal(r.ok, true);
});

test("tampered body, stale timestamp and missing header are rejected", async () => {
  const t = 1_765_000_000;
  const sig = await hmacSha256Hex(secret, `${t}.${body}`);
  assert.deepEqual(await verifyStripeSignature(body + " ", `t=${t},v1=${sig}`, [secret], t), { ok: false, reason: "no_matching_signature" });
  assert.deepEqual(await verifyStripeSignature(body, `t=${t},v1=${sig}`, [secret], t + 301), { ok: false, reason: "timestamp_out_of_tolerance" });
  assert.deepEqual(await verifyStripeSignature(body, null, [secret]), { ok: false, reason: "missing_header" });
  assert.deepEqual(await verifyStripeSignature(body, "garbage", [secret]), { ok: false, reason: "malformed_header" });
});

test("secret rotation: any configured secret may match", async () => {
  const t = 1_765_000_000;
  const sig = await hmacSha256Hex("whsec_new", `${t}.${body}`);
  const r = await verifyStripeSignature(body, `t=${t},v1=bad,v1=${sig}`, ["whsec_old", "whsec_new"], t);
  assert.equal(r.ok, true);
});

const checkoutPaid = {
  id: "evt_a",
  type: "checkout.session.completed",
  created: 1_765_000_000,
  livemode: true,
  data: {
    object: {
      id: "cs_test_1",
      mode: "payment",
      payment_status: "paid",
      amount_total: 4990,
      currency: "usd",
      payment_intent: "pi_1",
      customer: "cus_1",
      client_reference_id: "user_42",
      customer_details: { email: "Jess@Example.com ", address: { country: "US", postal_code: "10001" } },
      metadata: { attribution_id: "11111111-1111-1111-1111-111111111111", event_source_url: "https://ourchristmasstory.org/checkout" },
    },
  },
};

test("paid one-time checkout becomes a one_time ledger payment", () => {
  const f = stripeEventToFact(checkoutPaid);
  assert.equal(f.type, "payment");
  if (f.type !== "payment") return;
  assert.equal(f.ledgerKey, "cs:cs_test_1");
  assert.equal(f.kind, "one_time");
  assert.equal(f.amountCents, 4990);
  assert.equal(f.userId, "user_42");
  assert.equal(f.attributionId, "11111111-1111-1111-1111-111111111111");
  assert.equal(metaEventIdFor(f), "purchase_cs_test_1");
});

test("unpaid (delayed) checkout is ignored until async_payment_succeeded", () => {
  const unpaid = structuredClone(checkoutPaid);
  unpaid.data.object.payment_status = "unpaid";
  assert.equal(stripeEventToFact(unpaid).type, "ignore");
  const ok = structuredClone(checkoutPaid);
  ok.type = "checkout.session.async_payment_succeeded";
  const f = stripeEventToFact(ok);
  assert.equal(f.type, "payment");
  if (f.type === "payment") assert.equal(f.ledgerKey, "cs:cs_test_1"); // same key => idempotent
});

test("subscription: checkout + first invoice share one ledger key; renewals are separate", () => {
  const cs = structuredClone(checkoutPaid);
  cs.data.object.mode = "subscription";
  (cs.data.object as Record<string, unknown>).subscription = "sub_9";
  const a = stripeEventToFact(cs);
  const firstInvoice = {
    type: "invoice.paid",
    created: 1_765_000_100,
    data: { object: { id: "in_1", amount_paid: 999, currency: "usd", billing_reason: "subscription_create", parent: { subscription_details: { subscription: "sub_9", metadata: {} } } } },
  };
  const renewal = {
    type: "invoice.paid",
    created: 1_767_600_000,
    data: { object: { id: "in_2", amount_paid: 999, currency: "usd", billing_reason: "subscription_cycle", subscription: "sub_9" } },
  };
  const b = stripeEventToFact(firstInvoice);
  const c = stripeEventToFact(renewal);
  assert.ok(a.type === "payment" && b.type === "payment" && c.type === "payment");
  if (a.type !== "payment" || b.type !== "payment" || c.type !== "payment") return;
  assert.equal(a.ledgerKey, "subfirst:sub_9");
  assert.equal(b.ledgerKey, "subfirst:sub_9");
  assert.equal(b.kind, "subscription_first");
  assert.equal(c.ledgerKey, "inv:in_2");
  assert.equal(c.kind, "subscription_renewal");
  assert.equal(metaEventIdFor(c), "renewal_in_2");
});

test("zero-amount trial invoice is ignored", () => {
  const f = stripeEventToFact({ type: "invoice.paid", data: { object: { id: "in_0", amount_paid: 0, subscription: "sub_1" } } });
  assert.equal(f.type, "ignore");
});

test("refunds and disputes become adjustments", () => {
  const r = stripeEventToFact({
    type: "charge.refunded",
    created: 1_765_100_000,
    data: { object: { id: "ch_1", payment_intent: "pi_1", currency: "usd", amount_refunded: 4990, refunds: { data: [{ id: "re_1", amount: 4990, created: 1_765_100_000 }] } } },
  });
  assert.equal(r.type, "adjustment");
  if (r.type === "adjustment") {
    assert.equal(r.kind, "refund");
    assert.equal(r.stripeObjectId, "re_1");
    assert.equal(r.cumulativeRefundedCents, 4990);
  }
  const lost = stripeEventToFact({ type: "charge.dispute.closed", data: { object: { id: "dp_1", status: "lost", amount: 4990, currency: "usd", charge: "ch_1" } } });
  assert.equal(lost.type === "adjustment" && lost.kind, "dispute_lost");
  const pending = stripeEventToFact({ type: "charge.dispute.closed", data: { object: { id: "dp_2", status: "warning_closed" } } });
  assert.equal(pending.type, "ignore");
});
