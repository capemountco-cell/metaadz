-- MetaAdz: Stripe -> Meta Ads Conversion Tracker
-- Core schema. Every client-visible table carries owner_id and has RLS scoped to auth.uid().
-- Secrets live in metaadz_asset_secrets, which has RLS enabled and NO policies (service role only).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public.metaadz_set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Owner-level settings (global kill switch, automation defaults)
-- ---------------------------------------------------------------------------
create table public.metaadz_owner_settings (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  kill_switch boolean not null default false,
  automation_mode text not null default 'dry_run'
    check (automation_mode in ('dry_run', 'approval', 'auto')),
  max_actions_per_day int not null default 10 check (max_actions_per_day between 0 and 500),
  account_daily_budget_cap_cents bigint,           -- hard cap across all ad sets touched by automation
  stale_insights_hours int not null default 6 check (stale_insights_hours between 1 and 72),
  reporting_currency text not null default 'USD',
  timezone text not null default 'America/New_York',
  data_retention_days int not null default 400 check (data_retention_days between 30 and 1825),
  notify_on_failed_actions boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger owner_settings_updated before update on public.metaadz_owner_settings
  for each row execute function public.metaadz_set_updated_at();

-- ---------------------------------------------------------------------------
-- Sites: one row per website/business we track (ourchristmasstory.org first).
-- ---------------------------------------------------------------------------
create table public.metaadz_sites (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  domain text not null,
  is_primary boolean not null default false,
  -- Public, non-secret key the website tracker sends with attribution beacons.
  public_key text not null unique default ('pk_site_' || encode(extensions.gen_random_bytes(16), 'hex')),
  currency text not null default 'USD',
  timezone text not null default 'America/New_York',
  -- 'one_time_purchase' | 'first_subscription_payment' | 'any_paid_checkout'
  conversion_definition text not null default 'one_time_purchase'
    check (conversion_definition in ('one_time_purchase', 'first_subscription_payment', 'any_paid_checkout')),
  send_capi_for_renewals boolean not null default false,
  capi_enabled boolean not null default true,
  capi_test_event_code text,                       -- Events Manager "Test events" code during setup
  attribution_window text not null default '7d_click_1d_view',
  allowed_origins text[] not null default '{}',    -- CORS allow-list for the tracker endpoint
  -- Free-form brand/product facts used by creative generation + compliance lint.
  brand_profile jsonb not null default '{}'::jsonb,
  season_end_date date,                            -- e.g. Christmas: stop scaling / auto-pause after this
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, domain)
);
create index metaadz_sites_owner_idx on public.metaadz_sites (owner_id);
create trigger sites_updated before update on public.metaadz_sites
  for each row execute function public.metaadz_set_updated_at();

-- ---------------------------------------------------------------------------
-- Connected provider assets (Stripe account, Meta ad account / pixel / page)
-- ---------------------------------------------------------------------------
create table public.metaadz_connected_assets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid references public.metaadz_sites (id) on delete cascade,
  provider text not null check (provider in ('stripe', 'meta')),
  business_id text,
  ad_account_id text,          -- 'act_123...'
  pixel_id text,               -- Meta dataset / pixel ID
  page_id text,
  instagram_actor_id text,
  stripe_account_id text,
  display_name text,
  scopes text[] not null default '{}',
  status text not null default 'connected'
    check (status in ('pending', 'connected', 'error', 'revoked')),
  status_detail text,
  token_expires_at timestamptz,
  connected_at timestamptz not null default now(),
  last_verified_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (site_id, provider)
);
create index metaadz_connected_assets_owner_idx on public.metaadz_connected_assets (owner_id);
create trigger connected_assets_updated before update on public.metaadz_connected_assets
  for each row execute function public.metaadz_set_updated_at();

-- Encrypted secrets. Never exposed to clients (RLS on, no policies).
create table public.metaadz_asset_secrets (
  asset_id uuid not null references public.metaadz_connected_assets (id) on delete cascade,
  kind text not null check (kind in ('stripe_secret_key', 'stripe_webhook_secret', 'meta_access_token', 'meta_capi_token')),
  ciphertext text not null,    -- base64(iv || AES-GCM ciphertext), key = TOKEN_ENCRYPTION_KEY secret
  created_at timestamptz not null default now(),
  primary key (asset_id, kind)
);

-- ---------------------------------------------------------------------------
-- First-party attribution captured by the website tracker
-- ---------------------------------------------------------------------------
create table public.metaadz_visitor_attribution (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  anonymous_id text not null,
  user_id text,                -- the site's own internal user/customer reference, if any
  fbp text,
  fbc text,
  fbclid text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  meta_campaign_id text,       -- parsed from utm params when our url_tags template is used
  meta_adset_id text,
  meta_ad_id text,
  landing_url text,
  referrer_url text,
  client_user_agent text,
  client_ip_address inet,
  consent_state text not null default 'unknown' check (consent_state in ('granted', 'denied', 'unknown')),
  first_touch_at timestamptz not null default now(),
  last_touch_at timestamptz not null default now(),
  touch_count int not null default 1,
  unique (site_id, anonymous_id)
);
create index metaadz_visitor_attribution_owner_idx on public.metaadz_visitor_attribution (owner_id, site_id);
create index metaadz_visitor_attribution_ad_idx on public.metaadz_visitor_attribution (meta_ad_id);

-- ---------------------------------------------------------------------------
-- Stripe webhook ledger (dedupe + operational trace)
-- ---------------------------------------------------------------------------
create table public.metaadz_stripe_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  stripe_event_id text not null unique,
  type text not null,
  object_id text,
  livemode boolean not null default false,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'error')),
  error text
);
create index metaadz_stripe_events_owner_idx on public.metaadz_stripe_events (owner_id, site_id, received_at desc);

-- ---------------------------------------------------------------------------
-- Payments: Stripe is the ledger for money.
-- ledger_key: 'cs:<checkout_session>' | 'subfirst:<subscription>' | 'inv:<invoice>' | 'pi:<payment_intent>'
-- ---------------------------------------------------------------------------
create table public.metaadz_payments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  ledger_key text not null,
  kind text not null check (kind in ('one_time', 'subscription_first', 'subscription_renewal')),
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  stripe_invoice_id text,
  stripe_subscription_id text,
  stripe_customer_id text,
  stripe_charge_id text,
  user_id text,
  amount_cents bigint not null default 0,
  currency text not null default 'usd',
  paid_at timestamptz,
  status text not null default 'paid' check (status in ('pending', 'paid', 'refunded', 'partially_refunded', 'disputed')),
  refunded_cents bigint not null default 0,
  disputed_cents bigint not null default 0,
  is_acquisition boolean not null default false,
  attribution_id uuid references public.metaadz_visitor_attribution (id) on delete set null,
  meta_ad_id text,             -- copied from attribution for fast per-ad joins
  meta_campaign_id text,
  event_source_url text,
  customer_email_sha256 text,  -- hashed only; raw email is never stored
  livemode boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (site_id, ledger_key)
);
create index metaadz_payments_owner_paid_idx on public.metaadz_payments (owner_id, site_id, paid_at desc);
create index metaadz_payments_ad_idx on public.metaadz_payments (meta_ad_id, paid_at);
create unique index metaadz_payments_charge_uidx on public.metaadz_payments (stripe_charge_id) where stripe_charge_id is not null;
create trigger payments_updated before update on public.metaadz_payments
  for each row execute function public.metaadz_set_updated_at();

-- Refund / chargeback lifecycle facts (separate from the payment row)
create table public.metaadz_payment_adjustments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  payment_id uuid references public.metaadz_payments (id) on delete cascade,
  kind text not null check (kind in ('refund', 'dispute_opened', 'dispute_won', 'dispute_lost')),
  stripe_object_id text not null,
  amount_cents bigint not null,
  currency text not null,
  occurred_at timestamptz not null default now(),
  unique (kind, stripe_object_id)
);
create index metaadz_payment_adjustments_owner_idx on public.metaadz_payment_adjustments (owner_id, site_id, occurred_at desc);

-- ---------------------------------------------------------------------------
-- Meta Conversions API deliveries
-- ---------------------------------------------------------------------------
create table public.metaadz_meta_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  event_id text not null,
  payment_id uuid references public.metaadz_payments (id) on delete cascade,
  event_name text not null default 'Purchase',
  event_time timestamptz not null,
  value_cents bigint,
  currency text,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  request_payload jsonb,       -- stored without secrets
  response jsonb,
  error text,
  test_event_code text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (site_id, event_name, event_id)
);
create index metaadz_meta_events_queue_idx on public.metaadz_meta_events (status, next_attempt_at);
create index metaadz_meta_events_owner_idx on public.metaadz_meta_events (owner_id, site_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Meta ad objects + daily insights
-- ---------------------------------------------------------------------------
create table public.metaadz_meta_objects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  ad_account_id text not null,
  level text not null check (level in ('campaign', 'adset', 'ad')),
  meta_id text not null,
  parent_meta_id text,
  campaign_meta_id text,
  name text,
  status text,                 -- configured status
  effective_status text,
  objective text,
  daily_budget_cents bigint,
  lifetime_budget_cents bigint,
  creative jsonb,              -- { title, body, link_url, image_url, thumbnail_url, call_to_action }
  created_by_app boolean not null default false,
  last_seen_at timestamptz not null default now(),
  unique (ad_account_id, meta_id)
);
create index metaadz_meta_objects_owner_idx on public.metaadz_meta_objects (owner_id, site_id, level);
create index metaadz_meta_objects_parent_idx on public.metaadz_meta_objects (parent_meta_id);

create table public.metaadz_insights_daily (
  id bigserial primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  date date not null,
  ad_account_id text not null,
  campaign_id text,
  adset_id text,
  ad_id text not null,
  spend_cents bigint not null default 0,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  link_clicks bigint not null default 0,
  reach bigint,
  frequency numeric,
  meta_purchases numeric not null default 0,
  meta_purchase_value_cents bigint not null default 0,
  actions jsonb,
  attribution_setting text,
  account_currency text,
  fetched_at timestamptz not null default now(),
  unique (ad_account_id, ad_id, date)
);
create index metaadz_insights_daily_owner_idx on public.metaadz_insights_daily (owner_id, site_id, date);

create table public.metaadz_sync_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  kind text not null check (kind in ('insights', 'objects', 'capi_retry', 'automation')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'partial', 'error')),
  rows_written int not null default 0,
  detail text
);
create index metaadz_sync_runs_owner_idx on public.metaadz_sync_runs (owner_id, site_id, kind, started_at desc);

-- ---------------------------------------------------------------------------
-- Creative drafts + ad drafts (publish -> Meta, always PAUSED)
-- ---------------------------------------------------------------------------
create table public.metaadz_creative_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  source text not null default 'manual' check (source in ('manual', 'copy_kit', 'ai')),
  angle text,                  -- emotional | direct | gift_giver | ...
  headline text not null,
  primary_text text not null,
  description text,
  call_to_action text not null default 'LEARN_MORE',
  cta_label text,              -- the human CTA phrase, e.g. "Start my free preview"
  destination_url text not null,
  image_url text,
  video_brief text,
  lint jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft', 'approved', 'archived')),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index metaadz_creative_drafts_owner_idx on public.metaadz_creative_drafts (owner_id, site_id, created_at desc);
create trigger creative_drafts_updated before update on public.metaadz_creative_drafts
  for each row execute function public.metaadz_set_updated_at();

create table public.metaadz_ad_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  creative_id uuid references public.metaadz_creative_drafts (id) on delete set null,
  name text not null,
  objective text not null default 'OUTCOME_SALES',
  existing_campaign_id text,
  existing_adset_id text,
  daily_budget_cents bigint not null default 2000 check (daily_budget_cents > 0),
  countries text[] not null default '{US}',
  age_min int not null default 25,
  age_max int not null default 65,
  placements text not null default 'advantage_plus' check (placements in ('advantage_plus', 'facebook_instagram_feeds')),
  start_time timestamptz,
  end_time timestamptz,
  validation jsonb not null default '[]'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'validated', 'publishing', 'published_paused', 'failed')),
  meta_campaign_id text,
  meta_adset_id text,
  meta_creative_id text,
  meta_ad_id text,
  publish_error text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index metaadz_ad_drafts_owner_idx on public.metaadz_ad_drafts (owner_id, site_id, created_at desc);
create trigger ad_drafts_updated before update on public.metaadz_ad_drafts
  for each row execute function public.metaadz_set_updated_at();

-- ---------------------------------------------------------------------------
-- Automation rules + action log
-- ---------------------------------------------------------------------------
create table public.metaadz_automation_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('pause_no_purchases', 'pause_high_cpa', 'scale_winner', 'season_end_pause')),
  scope_level text not null default 'ad' check (scope_level in ('ad', 'adset', 'campaign')),
  scope_meta_ids text[] not null default '{}',     -- empty = every object at scope_level on the site
  enabled boolean not null default true,
  conditions jsonb not null default '{}'::jsonb,   -- kind-specific thresholds (see backend automation.ts)
  target_cpa_cents bigint,
  budget_cap_cents bigint,                         -- per ad set daily budget ceiling for scale actions
  cooldown_hours int not null default 24 check (cooldown_hours between 1 and 720),
  require_approval boolean not null default true,
  dry_run boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index metaadz_automation_rules_owner_idx on public.metaadz_automation_rules (owner_id, site_id);
create trigger automation_rules_updated before update on public.metaadz_automation_rules
  for each row execute function public.metaadz_set_updated_at();

create table public.metaadz_automation_actions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  rule_id uuid references public.metaadz_automation_rules (id) on delete set null,
  action text not null check (action in ('pause', 'activate', 'set_daily_budget')),
  object_level text not null,
  object_meta_id text not null,
  object_name text,
  before_value jsonb,
  after_value jsonb,
  evidence jsonb not null default '{}'::jsonb,
  reason text,
  actor text not null default 'automation',        -- 'automation' | 'user:<uuid>'
  status text not null default 'recommended'
    check (status in ('recommended', 'pending_approval', 'approved', 'executing', 'executed', 'rejected', 'failed', 'rolled_back', 'superseded')),
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  executed_at timestamptz
);
create index metaadz_automation_actions_owner_idx on public.metaadz_automation_actions (owner_id, site_id, created_at desc);
-- Duplicate-action lock: at most one open action per object.
create unique index metaadz_automation_actions_open_uidx on public.metaadz_automation_actions (object_meta_id)
  where status in ('recommended', 'pending_approval', 'approved', 'executing');

-- ---------------------------------------------------------------------------
-- Audit log + metaadz_alerts
-- ---------------------------------------------------------------------------
create table public.metaadz_audit_log (
  id bigserial primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid references public.metaadz_sites (id) on delete set null,
  actor text not null,
  route text not null,
  action text not null,
  target text,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index metaadz_audit_log_owner_idx on public.metaadz_audit_log (owner_id, created_at desc);

create table public.metaadz_alerts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid references public.metaadz_sites (id) on delete cascade,
  severity text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  kind text not null,
  title text not null,
  body text,
  dedupe_key text,
  acknowledged_at timestamptz,
  created_at timestamptz not null default now()
);
create index metaadz_alerts_owner_idx on public.metaadz_alerts (owner_id, created_at desc);
create unique index metaadz_alerts_dedupe_uidx on public.metaadz_alerts (owner_id, dedupe_key)
  where dedupe_key is not null and acknowledged_at is null;

-- Short-lived OAuth state (Meta login)
create table public.metaadz_oauth_states (
  state text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  site_id uuid not null references public.metaadz_sites (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes'
);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'metaadz_owner_settings', 'metaadz_sites', 'metaadz_connected_assets', 'metaadz_visitor_attribution', 'metaadz_stripe_events',
    'metaadz_payments', 'metaadz_payment_adjustments', 'metaadz_meta_events', 'metaadz_meta_objects', 'metaadz_insights_daily', 'metaadz_sync_runs',
    'metaadz_creative_drafts', 'metaadz_ad_drafts', 'metaadz_automation_rules', 'metaadz_automation_actions', 'metaadz_audit_log', 'metaadz_alerts'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (owner_id = (select auth.uid()))',
      t || '_owner_select', t);
  end loop;
end $$;

-- Writes from clients are limited to settings-like tables; everything else is written by the
-- backend with the service role after validation + audit logging.
create policy owner_settings_owner_write on public.metaadz_owner_settings for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

alter table public.metaadz_asset_secrets enable row level security;   -- no policies: service role only
alter table public.metaadz_oauth_states enable row level security;    -- no policies: service role only

-- ---------------------------------------------------------------------------
-- Retention: purge personal attribution data past the owner's retention window.
-- ---------------------------------------------------------------------------
create or replace function public.metaadz_purge_expired_attribution() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  delete from public.metaadz_visitor_attribution va
  using public.metaadz_owner_settings os
  where os.owner_id = va.owner_id
    and va.last_touch_at < now() - make_interval(days => os.data_retention_days)
    and not exists (select 1 from public.metaadz_payments p where p.attribution_id = va.id);
  get diagnostics n = row_count;
  delete from public.metaadz_oauth_states where expires_at < now();
  return n;
end $$;
revoke all on function public.metaadz_purge_expired_attribution() from public, anon, authenticated;
