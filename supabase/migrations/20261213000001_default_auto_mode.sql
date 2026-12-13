-- The owner chose profit-first automation: new accounts start in auto mode.
-- Actions stay bounded by the daily cap, max actions per day, per-rule limits and the kill switch.
alter table public.metaadz_owner_settings alter column automation_mode set default 'auto';
