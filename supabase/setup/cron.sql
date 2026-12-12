-- Run once in the Supabase SQL editor AFTER deploying the edge functions.
-- Schedules the `metaadz-cron` edge function (Insights sync, CAPI retries, automation evaluation,
-- retention purge). Replace <PROJECT_REF>. The cron secret was generated into Vault by
-- migration 20261212000002_server_secrets.sql, so no secret appears in this file.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Every 30 minutes: retry CAPI deliveries, sync Insights for the last 3 days, evaluate rules.
select cron.schedule(
  'metaadz-cron',
  '*/30 * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/metaadz-cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'metaadz_cron_secret')
    ),
    body := '{"jobs":["capi_retry","insights","automation"]}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- Nightly: retention purge + full object sync.
select cron.schedule(
  'metaadz-nightly',
  '17 7 * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/metaadz-cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'metaadz_cron_secret')
    ),
    body := '{"jobs":["objects","retention"]}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
