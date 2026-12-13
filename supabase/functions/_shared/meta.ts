// Thin Meta Graph API client. Version-specific mapping lives in core/metaMapping.ts.
import { DEFAULT_GRAPH_VERSION, isAuthError, isRateLimitError } from "./core/metaMapping.ts";
import { optionalEnv } from "./env.ts";
import { HttpError } from "./http.ts";

export function graphVersion(): string {
  return optionalEnv("METAADZ_META_GRAPH_VERSION") ?? DEFAULT_GRAPH_VERSION;
}

export function graphBase(): string {
  return `https://graph.facebook.com/${graphVersion()}`;
}

export class MetaApiError extends Error {
  status: number;
  body: unknown;
  rateLimited: boolean;
  authFailed: boolean;
  constructor(status: number, body: unknown) {
    // deno-lint-ignore no-explicit-any
    const err = (body as any)?.error;
    super(err?.error_user_msg ?? err?.message ?? `Meta API error ${status}`);
    this.status = status;
    this.body = body;
    this.rateLimited = isRateLimitError(body);
    this.authFailed = isAuthError(body);
  }
}

type Params = Record<string, string | number | boolean | object | null | undefined>;

function encodeParams(params: Params): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    sp.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return sp;
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

export async function metaGet<T = unknown>(path: string, token: string, params: Params = {}): Promise<T> {
  const url = path.startsWith("https://") ? new URL(path) : new URL(`${graphBase()}/${path.replace(/^\//, "")}`);
  if (!path.startsWith("https://")) {
    for (const [k, v] of encodeParams(params)) url.searchParams.set(k, v);
  }
  // Paging "next" URLs already include the token; we always (re)set it via header-safe query param.
  if (token) url.searchParams.set("access_token", token);
  const res = await fetch(url, { method: "GET" });
  const body = await parse(res);
  if (!res.ok) throw new MetaApiError(res.status, body);
  return body as T;
}

export async function metaPost<T = unknown>(path: string, token: string, params: Params = {}): Promise<T> {
  const sp = encodeParams(params);
  sp.set("access_token", token);
  const res = await fetch(`${graphBase()}/${path.replace(/^\//, "")}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: sp,
  });
  const body = await parse(res);
  // Meta sometimes answers a write with HTTP 200 and an error body (e.g. a pending security check).
  // deno-lint-ignore no-explicit-any
  if (!res.ok || (body as any)?.error) throw new MetaApiError(res.ok ? 400 : res.status, body);
  return body as T;
}

/** Follows paging.next until exhausted or maxPages reached. */
export async function metaGetAll<T>(path: string, token: string, params: Params = {}, maxPages = 50): Promise<T[]> {
  const out: T[] = [];
  // deno-lint-ignore no-explicit-any
  let page: any = await metaGet(path, token, params);
  for (let i = 0; i < maxPages; i++) {
    out.push(...((page?.data ?? []) as T[]));
    const next = page?.paging?.next;
    if (!next) break;
    page = await metaGet(next, token);
  }
  return out;
}

export function metaErrorToHttp(e: unknown): HttpError {
  if (e instanceof MetaApiError) {
    if (e.authFailed) return new HttpError(401, "meta_auth", "Meta access expired or was revoked. Reconnect Meta in Settings.");
    if (e.rateLimited) return new HttpError(429, "meta_rate_limited", "Meta rate limit reached. Try again in a few minutes.");
    return new HttpError(502, "meta_error", `Meta: ${e.message}`);
  }
  return new HttpError(502, "meta_error", e instanceof Error ? e.message : "Meta request failed.");
}
