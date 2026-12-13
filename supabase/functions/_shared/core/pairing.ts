// Pure helpers for QR sign-in (device pairing).

export const PAIRING_TTL_MS = 3 * 60 * 1000;

/** The link the Mac shows as a QR code; the iPhone camera opens it in the MetaAdz app. */
export function pairingLink(id: string, code: string): string {
  return `metaadz://pair?id=${encodeURIComponent(id)}&code=${encodeURIComponent(code)}`;
}

/** Uniform 6-digit code without modulo bias. */
export function sixDigitCode(random: Uint32Array = crypto.getRandomValues(new Uint32Array(1))): string {
  const limit = Math.floor(0x100000000 / 1_000_000) * 1_000_000;
  let n = random[0];
  while (n >= limit) n = crypto.getRandomValues(new Uint32Array(1))[0];
  return String(n % 1_000_000).padStart(6, "0");
}

export function cleanDeviceName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  return (s || "Mac").slice(0, 60);
}

export type PairingState = "pending" | "approved" | "consumed" | "expired";

export function pairingState(row: { expires_at: string; approved_at: string | null; consumed_at: string | null }, now: Date): PairingState {
  if (row.consumed_at) return "consumed";
  if (Date.parse(row.expires_at) <= now.getTime()) return "expired";
  return row.approved_at ? "approved" : "pending";
}

/** Constant-time string comparison for equal-length hex strings. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
