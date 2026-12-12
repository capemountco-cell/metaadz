-- Hourly Meta delivery (spend / impressions / clicks per ad per hour) for the "Hourly" view.
-- Hours come from Meta's hourly_stats_aggregated_by_advertiser_time_zone breakdown, i.e. they are in the
-- ad account's timezone. Only yesterday + today are synced on each insights run.

create table if not exists public.metaadz_insights_hourly (
  id bigserial primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  ad_account_id text not null,
  date date not null,
  hour int not null check (hour between 0 and 23),
  campaign_id text,
  adset_id text,
  ad_id text not null,
  spend_cents bigint not null default 0,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  link_clicks bigint not null default 0,
  meta_purchases numeric not null default 0,
  fetched_at timestamptz not null default now(),
  unique (ad_account_id, ad_id, date, hour)
);
create index if not exists metaadz_insights_hourly_site_date_idx on public.metaadz_insights_hourly (site_id, date);
create index if not exists metaadz_insights_hourly_owner_idx on public.metaadz_insights_hourly (owner_id, site_id, date);

-- Same RLS pattern as metaadz_insights_daily: owners can read their own rows; all writes go through
-- the backend with the service role (no insert/update/delete policies).
alter table public.metaadz_insights_hourly enable row level security;
drop policy if exists metaadz_insights_hourly_owner_select on public.metaadz_insights_hourly;
create policy metaadz_insights_hourly_owner_select on public.metaadz_insights_hourly
  for select to authenticated using (owner_id = (select auth.uid()));
