// Stripe webhook signature verification (no SDK; mirrors stripe.webhooks.constructEvent).
// https://docs.stripe.com/webhooks#verify-manually
import { hmacSha256Hex, timingSafeEqual } from "./crypto.ts";

export type SignatureResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "missing_header" | "malformed_header" | "timestamp_out_of_tolerance" | "no_matching_signature" };

export function parseSignatureHeader(header: string): { t: number | null; v1: string[] } {
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === "t") {
      const n = Number(v);
      t = Number.isFinite(n) ? n : null;
    } else if (k === "v1") {
      v1.push(v);
    }
  }
  return { t, v1 };
}

export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secrets: string[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): Promise<SignatureResult> {
  if (!header) return { ok: false, reason: "missing_header" };
  const { t, v1 } = parseSignatureHeader(header);
  if (t === null || v1.length === 0) return { ok: false, reason: "malformed_header" };
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return { ok: false, reason: "timestamp_out_of_tolerance" };
  const payload = `${t}.${rawBody}`;
  for (const secret of secrets) {
    if (!secret) continue;
    const expected = await hmacSha256Hex(secret, payload);
    if (v1.some((sig) => timingSafeEqual(sig, expected))) return { ok: true, timestamp: t };
  }
  return { ok: false, reason: "no_matching_signature" };
}
