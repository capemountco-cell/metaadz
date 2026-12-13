-- Hands-free retry: drafts that failed for a reason the owner fixes outside MetaAdz (Meta app still in
-- development mode, or a pending Facebook security check) go back to 'draft' so the next Hands-free run
-- resumes them from where they stopped. Alerts for drafts that have since gone live are cleared.
select cron.schedule('metaadz-hands-free-retry', '5,20,35,50 * * * *', $c$
  update public.metaadz_ad_drafts set status = 'draft'
  where status = 'failed'
    and (publish_error ilike '%development mode%' or publish_error ilike '%pending action%' or publish_error ilike '%authenticate your account%');
  update public.metaadz_alerts a set acknowledged_at = now()
  from public.metaadz_ad_drafts d
  where a.kind = 'hands_free_failed' and a.acknowledged_at is null
    and a.dedupe_key = 'hands_free_failed:' || d.id and d.status = 'live';
$c$);
