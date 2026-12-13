-- Sign in on a second device (the Mac) by scanning a QR code with an already signed-in device (the iPhone).
-- The Mac holds a random poll secret (only its hash is stored); the phone approves; the Mac then receives a session.
-- Requests expire after 3 minutes and can be used once. Service role only.
create table if not exists public.metaadz_pairings (
  id uuid primary key default gen_random_uuid(),
  poll_secret_hash text not null,
  confirm_code text not null check (confirm_code ~ '^\d{6}$'),
  device_name text not null default 'Mac',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '3 minutes',
  approved_by uuid references auth.users (id) on delete cascade,
  approved_at timestamptz,
  consumed_at timestamptz
);
create index if not exists metaadz_pairings_created_idx on public.metaadz_pairings (created_at);
alter table public.metaadz_pairings enable row level security; -- no policies: service role only
