-- Run once in the Supabase SQL editor AFTER deploying the edge functions.
-- Schedules the `cron` edge function (Insights sync, CAPI retries, automation evaluation,
-- retention purge). Replace the two placeholders. The secret is stored in Vault, not in this file.
--
--   <PROJECT_REF>   your project ref, e.g. abcdefghijklmnop
--   <CRON_SECRET>   the same random value you set with: supabase secrets set CRON_SECRET=...

create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('<CRON_SECRET>', 'metaadz_cron_secret');

-- Every 30 minutes: retry CAPI deliveries, sync Insights for the last 3 days, evaluate rules.
select cron.schedule(
  'metaadz-cron',
  '*/30 * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/cron',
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
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'metaadz_cron_secret')
    ),
    body := '{"jobs":["objects","retention"]}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
