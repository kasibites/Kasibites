-- Kasibites update: adds menu items with prices to listings.
-- Run this ONCE in Supabase > SQL Editor BEFORE uploading the new app files.
-- (If you have not yet run supabase-update-address.sql, run that first.)

alter table public.businesses
  add column if not exists menu jsonb not null default '[]'::jsonb
  check (jsonb_typeof(menu) = 'array' and jsonb_array_length(menu) <= 12 and octet_length(menu::text) <= 3000);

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
     or (select coalesce(jsonb_agg(e->'n'), '[]'::jsonb) from jsonb_array_elements(new.menu) e)
        is distinct from (select coalesce(jsonb_agg(e->'n'), '[]'::jsonb) from jsonb_array_elements(old.menu) e)
     or new.media is distinct from old.media then
    new.approved = false;
  else
    new.approved = old.approved;
  end if;
  return new;
end $$;
