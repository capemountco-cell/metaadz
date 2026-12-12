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

export function functionsBaseUrl(): string {
  return `${env("SUPABASE_URL")}/functions/v1`;
}
