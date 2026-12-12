// Meta Conversions API payload construction + response classification. Pure.
// https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/
import { sha256Hex } from "./crypto.ts";
import { minorToMajor } from "./money.ts";

export interface CapiInput {
  eventName: string;
  eventId: string;
  eventTime: Date;
  valueMinor: number;
  currency: string;
  eventSourceUrl: string;
  orderId?: string;
  consent: "granted" | "denied" | "unknown";
  fbp?: string | null;
  fbc?: string | null;
  clientUserAgent?: string | null;
  clientIpAddress?: string | null;
  email?: string | null;          // raw; hashed here, never stored
  emailSha256?: string | null;    // already-hashed alternative
  externalId?: string | null;     // site user id; hashed here
  country?: string | null;
  postalCode?: string | null;
}

export interface CapiEvent {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "website";
  event_source_url: string;
  user_data: Record<string, unknown>;
  custom_data: Record<string, unknown>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function hashedEmail(email: string): Promise<string> {
  return sha256Hex(normalizeEmail(email));
}

/** Builds one CAPI server event. fbp/fbc/user agent/IP are NOT hashed (per Meta spec); PII is SHA-256 hashed.
 *  When consent is "denied", only non-identifying fields are sent (no email/external_id/fbp/fbc/IP). */
export async function buildCapiEvent(input: CapiInput): Promise<CapiEvent> {
  const user: Record<string, unknown> = {};
  const allowIdentifiers = input.consent !== "denied";
  if (allowIdentifiers) {
    if (input.emailSha256) user.em = [input.emailSha256];
    else if (input.email) user.em = [await hashedEmail(input.email)];
    if (input.externalId) user.external_id = [await sha256Hex(input.externalId.trim())];
    if (input.fbp) user.fbp = input.fbp;
    if (input.fbc) user.fbc = input.fbc;
    if (input.clientIpAddress) user.client_ip_address = input.clientIpAddress;
    if (input.country) user.country = [await sha256Hex(input.country.trim().toLowerCase())];
    if (input.postalCode) user.zp = [await sha256Hex(input.postalCode.trim().toLowerCase().replace(/\s+/g, ""))];
  }
  if (input.clientUserAgent) user.client_user_agent = input.clientUserAgent;

  const custom: Record<string, unknown> = {
    currency: input.currency.toUpperCase(),
    value: minorToMajor(input.valueMinor, input.currency),
  };
  if (input.orderId) custom.order_id = input.orderId;

  return {
    event_name: input.eventName,
    event_time: Math.floor(input.eventTime.getTime() / 1000),
    event_id: input.eventId,
    action_source: "website",
    event_source_url: input.eventSourceUrl,
    user_data: user,
    custom_data: custom,
  };
}

export function buildCapiPayload(events: CapiEvent[], testEventCode?: string | null): Record<string, unknown> {
  const body: Record<string, unknown> = { data: events };
  if (testEventCode) body.test_event_code = testEventCode;
  return body;
}

/** Meta rejects events with event_time older than 7 days. */
export function isTooOldForCapi(eventTime: Date, now: Date = new Date()): boolean {
  return now.getTime() - eventTime.getTime() > 7 * 24 * 3600 * 1000 - 60_000;
}

const TRANSIENT_META_CODES = new Set([1, 2, 4, 17, 32, 341, 613, 80004]);

export function isTransientMetaError(httpStatus: number, body: unknown): boolean {
  if (httpStatus === 429 || httpStatus >= 500) return true;
  // deno-lint-ignore no-explicit-any
  const err = (body as any)?.error;
  if (!err) return false;
  if (err.is_transient === true) return true;
  return TRANSIENT_META_CODES.has(Number(err.code));
}

export const MAX_CAPI_ATTEMPTS = 8;

/** Exponential backoff: 1m, 2m, 4m ... capped at 6h. */
export function nextAttemptDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 6 * 3600 * 1000);
}
