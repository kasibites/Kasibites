-- Kasibites update: adds an optional street address to listings.
-- Run this ONCE in Supabase > SQL Editor BEFORE uploading the new app files.

alter table public.businesses
  add column if not exists address text not null default ''
  check (char_length(address) <= 120);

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
     or new.media is distinct from old.media then
    new.approved = false;
  else
    new.approved = old.approved;
  end if;
  return new;
end $$;
