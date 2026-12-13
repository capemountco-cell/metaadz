-- Competitor tracker built on the official Meta Ad Library API (GET /ads_archive). No scraping.
-- The Ad Library API only returns non-political ads that were delivered in the EU / UK, so the
-- default reached-countries set is European. Ad copy is stored only so we can classify the angle;
-- the apps show metadata and the Ad Library snapshot link, never the competitor's wording.

create table if not exists public.metaadz_competitors (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  label text not null,
  page_ids text[] not null default '{}',
  search_terms text[] not null default '{}',
  countries text[] not null default '{DE,AT,CH,NL,FR,IE,BE,LU,DK,SE,IT,ES,PL}',
  active boolean not null default true,
  last_synced_at timestamptz,
  last_sync_error text,
  created_at timestamptz not null default now()
);
create index if not exists metaadz_competitors_owner_site_idx on public.metaadz_competitors (owner_id, site_id);

create table if not exists public.metaadz_competitor_ads (
  id bigserial primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  competitor_id uuid not null references public.metaadz_competitors (id) on delete cascade,
  library_id text not null,
  page_id text,
  page_name text,
  bodies text[] not null default '{}',
  link_titles text[] not null default '{}',
  link_captions text[] not null default '{}',
  link_descriptions text[] not null default '{}',
  snapshot_url text,
  languages text[] not null default '{}',
  platforms text[] not null default '{}',
  started_on date,
  stopped_on date,
  eu_total_reach bigint,
  target_ages text,
  target_gender text,
  target_locations jsonb,
  age_country_gender_reach jsonb,
  angle text not null default 'other',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (competitor_id, library_id)
);
create index if not exists metaadz_competitor_ads_owner_idx on public.metaadz_competitor_ads (owner_id, competitor_id);

-- Same RLS pattern as the other metaadz_* tables: owners can read their own rows; all writes go
-- through the metaadz-api / metaadz-cron functions with the service role (no write policies).
alter table public.metaadz_competitors enable row level security;
drop policy if exists metaadz_competitors_owner_select on public.metaadz_competitors;
create policy metaadz_competitors_owner_select on public.metaadz_competitors
  for select to authenticated using (owner_id = (select auth.uid()));

alter table public.metaadz_competitor_ads enable row level security;
drop policy if exists metaadz_competitor_ads_owner_select on public.metaadz_competitor_ads;
create policy metaadz_competitor_ads_owner_select on public.metaadz_competitor_ads
  for select to authenticated using (owner_id = (select auth.uid()));

-- Optional Ad Library token in Vault (secret name: metaadz_ad_library_token). The owner adds it
-- by hand in the Vault UI; this migration never creates or reads a value. Without it the site's
-- connected Meta token is used. Extend the service-role-only reader to allow that one name.
create or replace function public.metaadz_server_secret(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select ds.decrypted_secret
  from vault.decrypted_secrets ds
  where p_name in ('token_encryption_key', 'cron_secret', 'ad_library_token')
    and ds.name = 'metaadz_' || p_name
  limit 1
$$;
revoke all on function public.metaadz_server_secret(text) from public, anon, authenticated;
grant execute on function public.metaadz_server_secret(text) to service_role;

-- Single-owner lock (see 20261213000002_owner_lock.sql) for the competitor tables.
drop trigger if exists metaadz_owner_lock on public.metaadz_competitors;
create trigger metaadz_owner_lock before insert or update of owner_id on public.metaadz_competitors
  for each row execute function public.metaadz_enforce_owner();
drop trigger if exists metaadz_owner_lock on public.metaadz_competitor_ads;
create trigger metaadz_owner_lock before insert or update of owner_id on public.metaadz_competitor_ads
  for each row execute function public.metaadz_enforce_owner();
