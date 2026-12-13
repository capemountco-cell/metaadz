import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCapiEvent, buildCapiPayload, isTooOldForCapi, isTransientMetaError, nextAttemptDelayMs } from "../../supabase/functions/_shared/core/capi.ts";
import { sha256Hex } from "../../supabase/functions/_shared/core/crypto.ts";

const base = {
  eventName: "Purchase",
  eventId: "purchase_cs_1",
  eventTime: new Date("2026-12-12T15:00:00Z"),
  valueMinor: 4990,
  currency: "usd",
  eventSourceUrl: "https://ourchristmasstory.org/checkout",
  orderId: "cs_1",
  fbp: "fb.1.1765000000000.123456789",
  fbc: "fb.1.1765000000000.AbCdEf",
  clientUserAgent: "Mozilla/5.0",
  email: "  Jess@Example.com",
  externalId: "user_42",
};

test("CAPI event hashes PII but not fbp/fbc, value in major units", async () => {
  const e = await buildCapiEvent({ ...base, consent: "granted" });
  assert.equal(e.event_id, "purchase_cs_1");
  assert.equal(e.action_source, "website");
  assert.equal(e.event_time, Math.floor(Date.parse("2026-12-12T15:00:00Z") / 1000));
  assert.deepEqual(e.custom_data, { currency: "USD", value: 49.9, order_id: "cs_1" });
  assert.equal(e.user_data.fbp, base.fbp);
  assert.equal(e.user_data.fbc, base.fbc);
  assert.deepEqual(e.user_data.em, [await sha256Hex("jess@example.com")]);
  assert.deepEqual(e.user_data.external_id, [await sha256Hex("user_42")]);
  assert.equal(JSON.stringify(e).includes("Jess@Example.com"), false);
});

test("denied consent strips identifiers", async () => {
  const e = await buildCapiEvent({ ...base, consent: "denied" });
  assert.equal(e.user_data.em, undefined);
  assert.equal(e.user_data.fbp, undefined);
  assert.equal(e.user_data.fbc, undefined);
  assert.equal(e.user_data.client_user_agent, "Mozilla/5.0");
});

test("test_event_code only when provided; zero-decimal currencies", async () => {
  assert.deepEqual(Object.keys(buildCapiPayload([])), ["data"]);
  assert.equal(buildCapiPayload([], "TEST123").test_event_code, "TEST123");
  const jpy = await buildCapiEvent({ ...base, consent: "granted", valueMinor: 5000, currency: "jpy" });
  assert.equal(jpy.custom_data.value, 5000);
});

test("retry classification and backoff", () => {
  assert.equal(isTransientMetaError(500, {}), true);
  assert.equal(isTransientMetaError(429, {}), true);
  assert.equal(isTransientMetaError(400, { error: { code: 100, message: "Invalid parameter" } }), false);
  assert.equal(isTransientMetaError(400, { error: { code: 2, is_transient: true } }), true);
  assert.equal(nextAttemptDelayMs(1), 60_000);
  assert.equal(nextAttemptDelayMs(3), 240_000);
  assert.equal(nextAttemptDelayMs(30), 6 * 3600 * 1000);
  assert.equal(isTooOldForCapi(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-12T00:00:00Z")), true);
  assert.equal(isTooOldForCapi(new Date("2026-12-10T00:00:00Z"), new Date("2026-12-12T00:00:00Z")), false);
});
