-- Server-generated secrets for the MetaAdz Edge Functions, kept in Supabase Vault.
-- The values are random, generated inside the database, and only readable by the service role
-- through metaadz_server_secret(). Nothing is written to env files, the repo or the apps.

create or replace function public.metaadz_server_secret(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select ds.decrypted_secret
  from vault.decrypted_secrets ds
  where p_name in ('token_encryption_key', 'cron_secret')
    and ds.name = 'metaadz_' || p_name
  limit 1
$$;
revoke all on function public.metaadz_server_secret(text) from public, anon, authenticated;
grant execute on function public.metaadz_server_secret(text) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'metaadz_token_encryption_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'base64'), 'metaadz_token_encryption_key',
      'MetaAdz: AES-256-GCM key for stored Stripe/Meta tokens. Rotating it makes stored tokens unreadable.');
  end if;
  if not exists (select 1 from vault.secrets where name = 'metaadz_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'metaadz_cron_secret',
      'MetaAdz: shared secret the pg_cron job sends to the metaadz-cron function.');
  end if;
end $$;
