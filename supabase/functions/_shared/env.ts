import { HttpError } from "./http.ts";

export function env(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new HttpError(500, "server_misconfigured", `Missing server secret ${name}. See README "Secrets".`);
  return v;
}

export function optionalEnv(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.length > 0 ? v : undefined;
}

// Server-generated secrets (token encryption key, cron secret) live in Supabase Vault and are read
// through a service-role-only function, so they never pass through env files, chat or the apps.
// An env var of the same name (METAADZ_TOKEN_ENCRYPTION_KEY / METAADZ_CRON_SECRET) overrides Vault.
const vaultCache = new Map<string, string>();
export type ServerSecretName = "token_encryption_key" | "cron_secret" | "ad_library_token";

export async function serverSecret(name: ServerSecretName): Promise<string> {
  const value = await optionalServerSecret(name);
  if (!value) throw new HttpError(500, "server_misconfigured", `Missing server secret ${name} in Vault. See README "Secrets".`);
  return value;
}

/** Like serverSecret, but returns null when the secret isn't set (e.g. the optional Ad Library token). */
export async function optionalServerSecret(name: ServerSecretName): Promise<string | null> {
  const override = optionalEnv(`METAADZ_${name.toUpperCase()}`);
  if (override) return override;
  const hit = vaultCache.get(name);
  if (hit) return hit;
  const res = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/metaadz_server_secret`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
      Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`,
    },
    body: JSON.stringify({ p_name: name }),
  });
  const value = res.ok ? await res.json() as string | null : null;
  if (!value) return null;
  vaultCache.set(name, value);
  return value;
}

export function functionsBaseUrl(): string {
  return `${env("SUPABASE_URL")}/functions/v1`;
}
