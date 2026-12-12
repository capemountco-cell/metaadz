import { type Db, type OwnerSettings, ownerSettings, type Site, siteForOwner } from "../_shared/db.ts";
import { HttpError, uuidParam } from "../_shared/http.ts";

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  db: Db;
  userId: string;
  actor: string;
  body: Record<string, unknown>;
  site(): Promise<Site>;
  settings(): Promise<OwnerSettings>;
}

export type Handler = (ctx: Ctx) => Promise<unknown>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
  public?: boolean;
}

export class Router {
  routes: Route[] = [];

  add(method: string, path: string, handler: Handler, opts: { public?: boolean } = {}): void {
    const keys: string[] = [];
    const pattern = new RegExp(
      "^" + path.replace(/\/:([a-zA-Z_]+)/g, (_m, k) => {
        keys.push(k);
        return "/([^/]+)";
      }) + "/?$",
    );
    this.routes.push({ method, pattern, keys, handler, public: opts.public });
  }

  match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.pattern.exec(path);
      if (!m) continue;
      const params: Record<string, string> = {};
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      return { route: r, params };
    }
    return null;
  }
}

/** Site id from body.site_id or ?site_id=, ownership-checked. */
export function siteLoader(db: Db, userId: string, url: URL, body: Record<string, unknown>): () => Promise<Site> {
  let cached: Site | null = null;
  return async () => {
    if (cached) return cached;
    const raw = (typeof body.site_id === "string" ? body.site_id : null) ?? url.searchParams.get("site_id");
    cached = await siteForOwner(db, userId, uuidParam(raw, "site_id"));
    return cached;
  };
}

export function settingsLoader(db: Db, userId: string): () => Promise<OwnerSettings> {
  let cached: OwnerSettings | null = null;
  return async () => (cached ??= await ownerSettings(db, userId));
}

export function requireConfirm(body: Record<string, unknown>, what: string): void {
  if (body.confirm !== true) throw new HttpError(428, "confirmation_required", `Confirm to ${what}.`);
}
