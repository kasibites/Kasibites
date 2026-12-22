-- Kasibites update: a name and a price under each photo.
-- Run this ONCE in Supabase > SQL Editor BEFORE uploading the new app files.
-- Safe to run even if you skipped the earlier address / menu updates.

alter table public.businesses add column if not exists address text not null default '' check (char_length(address) <= 120);

-- Replace the old "at most 4 files" rule on media with "at most 12 files"
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.businesses'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%media%'
  loop
    execute format('alter table public.businesses drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.businesses add constraint businesses_media_len
  check (jsonb_typeof(media) = 'array' and jsonb_array_length(media) <= 12 and octet_length(media::text) <= 6000);

-- Changing a photo, its name, or other details sends the listing back for review.
-- Changing only a price does not.
create or replace function public.guard_business() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at = now();
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.approved = false;
  elsif new.name is distinct from old.name
     or new.category is distinct from old.category
     or new.about is distinct from old.about
     or new.hours is distinct from old.hours
     or new.phone is distinct from old.phone
     or new.address is distinct from old.address
     or (select coalesce(jsonb_agg(jsonb_build_array(e->'p', e->'t', e->'n')), '[]'::jsonb) from jsonb_array_elements(new.media) e)
        is distinct from (select coalesce(jsonb_agg(jsonb_build_array(e->'p', e->'t', e->'n')), '[]'::jsonb) from jsonb_array_elements(old.media) e) then
    new.approved = false;
  else
    new.approved = old.approved;
  end if;
  return new;
end $$;
