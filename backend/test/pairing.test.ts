import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDeviceName, pairingLink, pairingState, safeEqual, sixDigitCode } from "../../supabase/functions/_shared/core/pairing.ts";

test("pairing: six-digit codes are always 6 digits", () => {
  for (let i = 0; i < 500; i++) assert(/^\d{6}$/.test(sixDigitCode()));
  assert.equal(sixDigitCode(new Uint32Array([42])), "000042");
});

test("pairing: link carries id and code", () => {
  assert.equal(pairingLink("abc", "012345"), "metaadz://pair?id=abc&code=012345");
});

test("pairing: state machine", () => {
  const now = new Date("2026-12-13T10:00:00Z");
  const future = "2026-12-13T10:02:00Z", past = "2026-12-13T09:59:00Z";
  assert.equal(pairingState({ expires_at: future, approved_at: null, consumed_at: null }, now), "pending");
  assert.equal(pairingState({ expires_at: future, approved_at: past, consumed_at: null }, now), "approved");
  assert.equal(pairingState({ expires_at: past, approved_at: past, consumed_at: null }, now), "expired");
  assert.equal(pairingState({ expires_at: future, approved_at: past, consumed_at: past }, now), "consumed");
});

test("pairing: device name and comparison", () => {
  assert.equal(cleanDeviceName("  My Mac\n"), "My Mac");
  assert.equal(cleanDeviceName(undefined), "Mac");
  assert.equal(cleanDeviceName("x".repeat(100)).length, 60);
  assert(safeEqual("abc", "abc"));
  assert(!safeEqual("abc", "abd"));
  assert(!safeEqual("abc", "abcd"));
});
