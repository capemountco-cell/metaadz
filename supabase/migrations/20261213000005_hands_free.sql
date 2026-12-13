-- Hands-free (automation_mode = 'auto') publishes ad drafts and switches them on.
-- 'live': published and switched on.
alter table public.metaadz_ad_drafts drop constraint if exists metaadz_ad_drafts_status_check;
alter table public.metaadz_ad_drafts add constraint metaadz_ad_drafts_status_check
  check (status in ('draft', 'validated', 'publishing', 'published_paused', 'live', 'failed'));
