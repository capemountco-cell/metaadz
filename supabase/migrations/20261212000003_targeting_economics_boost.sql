-- Per-site targeting guardrails, unit economics (order costs) and a profit-gated budget boost window.

alter table public.metaadz_sites
  add column if not exists targeting_policy jsonb not null default '{}'::jsonb,
  add column if not exists unit_economics jsonb not null default '{}'::jsonb;

comment on column public.metaadz_sites.targeting_policy is
  'Allowed/default countries, default ages, placements. Drafts outside allowed_countries are rejected.';
comment on column public.metaadz_sites.unit_economics is
  'Cost to make one order per price tier plus payment fees. Used for break-even and profit checks.';

alter table public.metaadz_owner_settings
  add column if not exists boost_daily_budget_cap_cents bigint check (boost_daily_budget_cap_cents is null or boost_daily_budget_cap_cents > 0),
  add column if not exists boost_from date,
  add column if not exists boost_to date;

alter table public.metaadz_owner_settings
  drop constraint if exists metaadz_owner_settings_boost_dates;
alter table public.metaadz_owner_settings
  add constraint metaadz_owner_settings_boost_dates check (boost_from is null or boost_to is null or boost_from <= boost_to);

comment on column public.metaadz_owner_settings.boost_daily_budget_cap_cents is
  'Higher account cap used only between boost_from and boost_to, and only while recent Meta-attributed profit is above zero.';

-- New ads default to Facebook + Instagram feeds (no Audience Network) and ages 30-65.
alter table public.metaadz_ad_drafts alter column placements set default 'facebook_instagram_feeds';
alter table public.metaadz_ad_drafts alter column age_min set default 30;
