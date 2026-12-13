export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const API_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...API_CORS, ...headers },
  });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
  console.error("unhandled", e);
  return json({ error: { code: "internal", message: "Something went wrong. It has been logged." } }, 500);
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    const text = await req.text();
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be JSON.");
  }
}

// ---- tiny input validators (avoid trusting client payloads) ----
export function reqString(o: Record<string, unknown>, k: string, max = 2000): string {
  const v = o[k];
  if (typeof v !== "string" || v.trim().length === 0) throw new HttpError(400, "invalid_input", `${k} is required.`);
  if (v.length > max) throw new HttpError(400, "invalid_input", `${k} is too long.`);
  return v.trim();
}

export function optString(o: Record<string, unknown>, k: string, max = 2000): string | null | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v !== "string") throw new HttpError(400, "invalid_input", `${k} must be a string.`);
  if (v.length > max) throw new HttpError(400, "invalid_input", `${k} is too long.`);
  return v.trim();
}

export function optInt(o: Record<string, unknown>, k: string, min: number, max: number): number | null | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new HttpError(400, "invalid_input", `${k} must be an integer between ${min} and ${max}.`);
  }
  return v;
}

export function optBool(o: Record<string, unknown>, k: string): boolean | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new HttpError(400, "invalid_input", `${k} must be true or false.`);
  return v;
}

export function oneOf<T extends string>(o: Record<string, unknown>, k: string, allowed: readonly T[]): T | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new HttpError(400, "invalid_input", `${k} must be one of ${allowed.join(", ")}.`);
  }
  return v as T;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function dateParam(url: URL, k: string, fallback: string): string {
  const v = url.searchParams.get(k);
  if (!v) return fallback;
  if (!DATE.test(v)) throw new HttpError(400, "invalid_input", `${k} must be YYYY-MM-DD.`);
  return v;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(v: string | null | undefined, name: string): string {
  if (!v || !UUID.test(v)) throw new HttpError(400, "invalid_input", `${name} must be a UUID.`);
  return v;
}
