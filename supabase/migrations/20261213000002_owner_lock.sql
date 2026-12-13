-- Single-owner lock: MetaAdz data can only ever belong to the one allowed account.
-- fillsign is shared with other apps, so sign-ups can't be disabled project-wide; instead every
-- MetaAdz table refuses rows owned by anyone else. The allowed email lives only in this database.
create table if not exists public.metaadz_allowed_owners (
  email text primary key check (email = lower(email))
);
alter table public.metaadz_allowed_owners enable row level security; -- no policies: service role only
-- The allowed email is inserted directly in the database (kept out of the repo):
--   insert into public.metaadz_allowed_owners (email) values ('<your email>');

create or replace function public.metaadz_enforce_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_id is null or not exists (
    select 1 from auth.users u
    join public.metaadz_allowed_owners a on a.email = lower(u.email)
    where u.id = new.owner_id and u.email_confirmed_at is not null
  ) then
    raise exception 'metaadz: this account is not allowed to use MetaAdz' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.metaadz_enforce_owner() from public, anon, authenticated;

do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    join information_schema.tables tb using (table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'owner_id'
      and c.table_name like 'metaadz\_%' and tb.table_type = 'BASE TABLE'
  loop
    execute format('drop trigger if exists metaadz_owner_lock on public.%I', t);
    execute format('create trigger metaadz_owner_lock before insert or update of owner_id on public.%I for each row execute function public.metaadz_enforce_owner()', t);
  end loop;
end $$;
