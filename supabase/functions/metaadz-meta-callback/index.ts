// GET /functions/v1/metaadz-meta-callback: Meta's OAuth redirect. Authenticated by the single-use state.
// Answers with a redirect into the app (metaadz://meta-connected?...), so the login sheet closes by itself.
import { adminClient } from "../_shared/db.ts";
import { finishMetaOAuth, redirectTo } from "../_shared/metaOAuth.ts";

Deno.serve(async (req) => {
  if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
  return redirectTo(await finishMetaOAuth(adminClient(), new URL(req.url)));
});
