-- Kasibites database setup (version 2: with listing review and customer reports).
-- Paste all of this into Supabase > SQL Editor > New query, then press Run.
-- Safe to run more than once, and safe to run on top of the first version.

-- 1. One listing per business owner
create table if not exists public.businesses (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  category   text not null,
  about      text not null default '' check (char_length(about) <= 280),
  hours      text not null default '' check (char_length(hours) <= 60),
  phone      text not null default '' check (char_length(phone) <= 30),
  address    text not null default '' check (char_length(address) <= 120),
  menu       jsonb not null default '[]'::jsonb check (jsonb_typeof(menu) = 'array' and jsonb_array_length(menu) <= 12 and octet_length(menu::text) <= 3000),
  is_open    boolean not null default true,
  is_live    boolean not null default false,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  media      jsonb not null default '[]'::jsonb check (jsonb_typeof(media) = 'array' and jsonb_array_length(media) <= 4),
  updated_at timestamptz not null default now()
);

-- New in version 2: listings start hidden until a reviewer approves them
alter table public.businesses add column if not exists approved boolean not null default false;
-- New in version 4: menu items with prices (price changes do not need a new review, item names do)
alter table public.businesses add column if not exists menu jsonb not null default '[]'::jsonb check (jsonb_typeof(menu) = 'array' and jsonb_array_length(menu) <= 12 and octet_length(menu::text) <= 3000);
-- New in version 3: optional street address
alter table public.businesses add column if not exists address text not null default '' check (char_length(address) <= 120);

create index if not exists businesses_lat_lng_idx on public.businesses (lat, lng);

-- 2. Reviewers (admins). Add yourself in step 7 below.
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.admins enable row level security;

drop policy if exists "admins can see their own row" on public.admins;
create policy "admins can see their own row" on public.admins
  for select to authenticated using (user_id = auth.uid());

create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;

-- 3. Server-side guard. Owners can never approve themselves.
--    Changing the name, photos, description, hours, phone or address sends a listing back for review.
--    Moving the spot, opening or closing, and live location updates do not.
create or replace function public.guard_business() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at = now();
  -- Admins, and changes made from the Supabase dashboard (no signed-in user), are trusted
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

drop trigger if exists businesses_touch on public.businesses;
drop trigger if exists businesses_guard on public.businesses;
create trigger businesses_guard before insert or update on public.businesses
for each row execute function public.guard_business();

-- 4. Who can do what on listings
alter table public.businesses enable row level security;

drop policy if exists "anyone can read listings" on public.businesses;
drop policy if exists "read approved, own or all for admins" on public.businesses;
create policy "read approved, own or all for admins" on public.businesses
  for select using (approved or auth.uid() = user_id or public.is_admin());

drop policy if exists "owners add their listing" on public.businesses;
create policy "owners add their listing" on public.businesses
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "owners edit their listing" on public.businesses;
drop policy if exists "owners and admins edit" on public.businesses;
create policy "owners and admins edit" on public.businesses
  for update to authenticated
  using (auth.uid() = user_id or public.is_admin())
  with check (auth.uid() = user_id or public.is_admin());

drop policy if exists "owners remove their listing" on public.businesses;
drop policy if exists "owners and admins remove" on public.businesses;
create policy "owners and admins remove" on public.businesses
  for delete to authenticated using (auth.uid() = user_id or public.is_admin());

-- 5. Customer reports (anyone can report once per phone per listing; only admins can read them)
create table if not exists public.reports (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(user_id) on delete cascade,
  reason      text not null check (reason in ('Not a food business','Offensive photos or video','Wrong location','Scam or fake','Other')),
  reporter    text not null check (char_length(reporter) between 8 and 64),
  created_at  timestamptz not null default now(),
  unique (business_id, reporter)
);
alter table public.reports enable row level security;

drop policy if exists "anyone can report" on public.reports;
create policy "anyone can report" on public.reports
  for insert to anon, authenticated with check (true);

drop policy if exists "admins read reports" on public.reports;
create policy "admins read reports" on public.reports
  for select to authenticated using (public.is_admin());

drop policy if exists "admins clear reports" on public.reports;
create policy "admins clear reports" on public.reports
  for delete to authenticated using (public.is_admin());

-- 6. Live updates, and storage for photos and videos
do $$
begin
  alter publication supabase_realtime add table public.businesses;
exception when duplicate_object then null;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 20971520,
        array['image/jpeg','image/png','image/webp','video/mp4','video/webm'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "owners upload to own folder" on storage.objects;
create policy "owners upload to own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "owners delete from own folder" on storage.objects;
drop policy if exists "owners and admins delete media" on storage.objects;
create policy "owners and admins delete media" on storage.objects
  for delete to authenticated
  using (bucket_id = 'media' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- 7. Make yourself a reviewer.
--    First create an account in the app with your email. Then run this line in a new query,
--    with your own email in place of the example:
--
--    insert into public.admins (user_id)
--    select id from auth.users where email = 'you@example.com'
--    on conflict do nothing;
--
--    Listings that already existed before version 2 become hidden. Approve them in the Review
--    tab, or approve them all at once with:  update public.businesses set approved = true;
