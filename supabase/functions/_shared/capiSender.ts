// Sends queued Meta Conversions API events with retry + backoff. Never creates ledger rows.
import { buildCapiEvent, buildCapiPayload, isTooOldForCapi, isTransientMetaError, MAX_CAPI_ATTEMPTS, nextAttemptDelayMs } from "./core/capi.ts";
import { type Db, must, raiseAlert } from "./db.ts";
import { graphBase } from "./meta.ts";
import { assetFor, getSecret } from "./secrets.ts";

interface QueuedEvent {
  id: string;
  owner_id: string;
  site_id: string;
  event_id: string;
  event_name: string;
  event_time: string;
  value_cents: number | null;
  currency: string | null;
  attempts: number;
  payment_id: string | null;
  test_event_code: string | null;
}

export async function sendMetaEvents(db: Db, opts: { siteId?: string; eventIds?: string[]; limit?: number } = {}): Promise<{ sent: number; failed: number; skipped: number }> {
  let q = db.from("metaadz_meta_events").select("*")
    .in("status", ["queued", "failed"])
    .lt("attempts", MAX_CAPI_ATTEMPTS)
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at", { ascending: true })
    .limit(opts.limit ?? 50);
  if (opts.siteId) q = q.eq("site_id", opts.siteId);
  if (opts.eventIds) q = q.in("id", opts.eventIds);
  const events = must(await q, "loading CAPI queue") as QueuedEvent[];
  let sent = 0, failed = 0, skipped = 0;

  const tokenCache = new Map<string, { token: string; pixelId: string } | null>();
  for (const ev of events) {
    let creds = tokenCache.get(ev.site_id);
    if (creds === undefined) {
      const asset = await assetFor(db, ev.site_id, "meta");
      const token = asset ? (await getSecret(db, asset.id, "meta_capi_token")) ?? (await getSecret(db, asset.id, "meta_access_token")) : null;
      creds = asset?.pixel_id && token ? { token, pixelId: asset.pixel_id } : null;
      tokenCache.set(ev.site_id, creds);
    }
    if (!creds) {
      // Not connected yet: leave queued and look again in an hour.
      await db.from("metaadz_meta_events").update({ error: "Meta Pixel/dataset not connected", next_attempt_at: new Date(Date.now() + 3_600_000).toISOString() }).eq("id", ev.id);
      skipped++;
      continue;
    }
    const eventTime = new Date(ev.event_time);
    if (isTooOldForCapi(eventTime)) {
      await db.from("metaadz_meta_events").update({ status: "skipped", error: "Event older than Meta's 7-day limit" }).eq("id", ev.id);
      skipped++;
      continue;
    }

    // deno-lint-ignore no-explicit-any
    const payment: any = ev.payment_id
      ? must(await db.from("metaadz_payments").select("user_id, customer_email_sha256, event_source_url, stripe_checkout_session_id, stripe_invoice_id, attribution_id").eq("id", ev.payment_id).maybeSingle(), "loading payment")
      : null;
    // deno-lint-ignore no-explicit-any
    const attr: any = payment?.attribution_id
      ? must(await db.from("metaadz_visitor_attribution").select("fbp, fbc, client_user_agent, client_ip_address, consent_state, landing_url").eq("id", payment.attribution_id).maybeSingle(), "loading attribution")
      : null;

    const event = await buildCapiEvent({
      eventName: ev.event_name,
      eventId: ev.event_id,
      eventTime,
      valueMinor: ev.value_cents ?? 0,
      currency: ev.currency ?? "usd",
      eventSourceUrl: payment?.event_source_url ?? attr?.landing_url ?? "",
      orderId: payment?.stripe_checkout_session_id ?? payment?.stripe_invoice_id ?? undefined,
      consent: attr?.consent_state ?? "unknown",
      fbp: attr?.fbp,
      fbc: attr?.fbc,
      clientUserAgent: attr?.client_user_agent,
      clientIpAddress: attr?.client_ip_address,
      emailSha256: payment?.customer_email_sha256,
      externalId: payment?.user_id,
    });
    const payload = buildCapiPayload([event], ev.test_event_code);
    const attempts = ev.attempts + 1;
    try {
      const res = await fetch(`${graphBase()}/${creds.pixelId}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Token goes in the body (per CAPI docs) and is never persisted in request_payload.
        body: JSON.stringify({ ...payload, access_token: creds.token }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        await db.from("metaadz_meta_events").update({ status: "sent", attempts, request_payload: payload, response: body, error: null, sent_at: new Date().toISOString() }).eq("id", ev.id);
        sent++;
      } else {
        const transient = isTransientMetaError(res.status, body);
        const giveUp = !transient || attempts >= MAX_CAPI_ATTEMPTS;
        await db.from("metaadz_meta_events").update({
          status: "failed",
          attempts: giveUp ? MAX_CAPI_ATTEMPTS : attempts,
          request_payload: payload,
          response: body,
          // deno-lint-ignore no-explicit-any
          error: (body as any)?.error?.message ?? `HTTP ${res.status}`,
          next_attempt_at: new Date(Date.now() + nextAttemptDelayMs(attempts)).toISOString(),
        }).eq("id", ev.id);
        failed++;
        if (giveUp) {
          await raiseAlert(db, {
            owner_id: ev.owner_id, site_id: ev.site_id, severity: "warning", kind: "capi_failed",
            title: "Meta Conversions API rejected a purchase",
            // deno-lint-ignore no-explicit-any
            body: `Event ${ev.event_id}: ${(body as any)?.error?.message ?? res.status}. Open Conversions to retry.`,
            dedupe_key: `capi_failed:${ev.site_id}`,
          });
        }
      }
    } catch (e) {
      await db.from("metaadz_meta_events").update({
        status: "failed", attempts, request_payload: payload, error: e instanceof Error ? e.message : "network error",
        next_attempt_at: new Date(Date.now() + nextAttemptDelayMs(attempts)).toISOString(),
      }).eq("id", ev.id);
      failed++;
    }
  }
  return { sent, failed, skipped };
}
