// QR sign-in: the Mac starts a pairing and shows a QR code, the signed-in iPhone approves it,
// and the Mac receives its own Supabase session. No password is typed on the Mac.
import { createClient } from "npm:@supabase/supabase-js@2";
import { bytesToHex, sha256Hex } from "../_shared/core/crypto.ts";
import { cleanDeviceName, pairingLink, pairingState, safeEqual, sixDigitCode } from "../_shared/core/pairing.ts";
import { audit, type Db, must } from "../_shared/db.ts";
import { env } from "../_shared/env.ts";
import { HttpError, reqString, uuidParam } from "../_shared/http.ts";
import type { Router } from "./router.ts";

const MAX_OPEN_PAIRINGS = 30;

interface PairingRow {
  id: string;
  poll_secret_hash: string;
  confirm_code: string;
  device_name: string;
  expires_at: string;
  approved_by: string | null;
  approved_at: string | null;
  consumed_at: string | null;
}

export function registerPairingRoutes(r: Router): void {
  // Mac, signed out: create a pairing. Returns the poll secret once; only its hash is stored.
  r.add("POST", "/pair/start", async (c) => {
    await c.db.from("metaadz_pairings").delete().lt("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
    const { count } = await c.db.from("metaadz_pairings").select("id", { count: "exact", head: true })
      .is("consumed_at", null).gt("expires_at", new Date().toISOString());
    if ((count ?? 0) >= MAX_OPEN_PAIRINGS) throw new HttpError(429, "rate_limited", "Too many sign-in requests. Try again in a few minutes.");
    const pollSecret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    const code = sixDigitCode();
    const row = must(await c.db.from("metaadz_pairings").insert({
      poll_secret_hash: await sha256Hex(pollSecret), confirm_code: code, device_name: cleanDeviceName(c.body.device_name),
    }).select("id, expires_at").single(), "starting sign-in") as { id: string; expires_at: string };
    return { pairing_id: row.id, poll_secret: pollSecret, code, expires_at: row.expires_at, link: pairingLink(row.id, code) };
  }, { public: true });

  // iPhone, signed in: what is asking to sign in?
  r.add("GET", "/pair/:id", async (c) => {
    const row = await load(c.db, uuidParam(c.params.id, "id"));
    return { device_name: row.device_name, code: row.confirm_code, state: pairingState(row, new Date()) };
  });

  // iPhone, signed in: approve. The code from the QR must match.
  r.add("POST", "/pair/:id/approve", async (c) => {
    const row = await load(c.db, uuidParam(c.params.id, "id"));
    const code = reqString(c.body, "code", 6);
    if (!safeEqual(code, row.confirm_code)) throw new HttpError(400, "invalid_code", "That code doesn't match the one on your Mac.");
    if (pairingState(row, new Date()) !== "pending") throw new HttpError(410, "expired", "This sign-in request has expired. Show a new QR code on your Mac.");
    must(await c.db.from("metaadz_pairings").update({ approved_by: c.userId, approved_at: new Date().toISOString() })
      .eq("id", row.id).is("approved_at", null), "approving sign-in");
    await audit(c.db, { owner_id: c.userId, actor: c.actor, route: "POST /pair/:id/approve", action: "device.paired", target: row.id, detail: { device_name: row.device_name } });
    return { ok: true };
  });

  // Mac, signed out: poll with the secret. Once approved, returns a session for the approving account (once).
  r.add("POST", "/pair/:id/poll", async (c) => {
    const row = await load(c.db, uuidParam(c.params.id, "id"));
    const secret = reqString(c.body, "poll_secret", 128);
    if (!safeEqual(await sha256Hex(secret), row.poll_secret_hash)) throw new HttpError(404, "not_found", "Sign-in request not found.");
    const state = pairingState(row, new Date());
    if (state !== "approved") return { state };
    // Claim it first so a session is handed out at most once.
    const claimed = must(await c.db.from("metaadz_pairings").update({ consumed_at: new Date().toISOString() })
      .eq("id", row.id).is("consumed_at", null).select("id"), "finishing sign-in") as unknown[];
    if (claimed.length === 0) return { state: "consumed" };
    const { data: u, error: ue } = await c.db.auth.admin.getUserById(row.approved_by!);
    if (ue || !u.user?.email) throw new HttpError(500, "pair_failed", "Couldn't sign in. Try again.");
    const { data: link, error: le } = await c.db.auth.admin.generateLink({ type: "magiclink", email: u.user.email });
    if (le || !link.properties?.hashed_token) throw new HttpError(500, "pair_failed", "Couldn't sign in. Try again.");
    // Separate, throwaway client: verifying on the service-role client would switch it to the user's session.
    const anon = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: v, error: ve } = await anon.auth.verifyOtp({ type: "magiclink", token_hash: link.properties.hashed_token });
    if (ve || !v.session) throw new HttpError(500, "pair_failed", "Couldn't sign in. Try again.");
    return {
      state: "approved",
      session: {
        access_token: v.session.access_token, refresh_token: v.session.refresh_token, expires_in: v.session.expires_in,
        user: { id: v.session.user.id, email: v.session.user.email ?? null },
      },
    };
  }, { public: true });
}

async function load(db: Db, id: string): Promise<PairingRow> {
  const row = must(await db.from("metaadz_pairings").select("*").eq("id", id).maybeSingle(), "loading sign-in request") as PairingRow | null;
  if (!row) throw new HttpError(404, "not_found", "Sign-in request not found.");
  return row;
}
