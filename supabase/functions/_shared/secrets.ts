import { decryptSecret, encryptSecret } from "./core/crypto.ts";
import { type Db, must } from "./db.ts";
import { serverSecret } from "./env.ts";

export type SecretKind = "stripe_secret_key" | "stripe_webhook_secret" | "meta_access_token" | "meta_capi_token";

export async function putSecret(db: Db, assetId: string, kind: SecretKind, value: string): Promise<void> {
  const ciphertext = await encryptSecret(value, await serverSecret("token_encryption_key"));
  must(await db.from("metaadz_asset_secrets").upsert({ asset_id: assetId, kind, ciphertext }), "storing secret");
}

export async function getSecret(db: Db, assetId: string, kind: SecretKind): Promise<string | null> {
  const row = must(
    await db.from("metaadz_asset_secrets").select("ciphertext").eq("asset_id", assetId).eq("kind", kind).maybeSingle(),
    "loading secret",
  ) as { ciphertext: string } | null;
  if (!row) return null;
  return decryptSecret(row.ciphertext, await serverSecret("token_encryption_key"));
}

export interface Asset {
  id: string;
  owner_id: string;
  site_id: string;
  provider: "stripe" | "meta";
  business_id: string | null;
  ad_account_id: string | null;
  pixel_id: string | null;
  page_id: string | null;
  instagram_actor_id: string | null;
  stripe_account_id: string | null;
  display_name: string | null;
  scopes: string[];
  status: string;
  status_detail: string | null;
  token_expires_at: string | null;
  connected_at: string;
  last_verified_at: string | null;
}

export async function assetFor(db: Db, siteId: string, provider: "stripe" | "meta"): Promise<Asset | null> {
  return must(
    await db.from("metaadz_connected_assets").select("*").eq("site_id", siteId).eq("provider", provider).maybeSingle(),
    "loading connection",
  ) as Asset | null;
}
