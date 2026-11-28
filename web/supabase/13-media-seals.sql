-- Step 13. Sealed proof: every photo, video, and document gets a fingerprint and a server
-- time stamp the moment it's saved, so anyone can check later that it wasn't changed.
-- Run after 12-business-clips.sql, in a new query. Safe to run again.
--
-- Adds:
--   1. public.media_seals: one row per saved file. Nobody can change or delete a seal,
--      not even the person who made it.
--   2. Functions: seal_media() to make a seal, and media_seal() to read one.
--
-- How it works:
--   - The browser makes a SHA-256 fingerprint of the exact bytes it uploads.
--   - seal_media() checks that the caller uploaded that file, then saves the fingerprint
--     with the server's time. The phone's clock is never used.
--   - When someone opens the file, the browser makes the fingerprint again and compares.
--     A different fingerprint means the file was changed after it was saved.
--   - source = 'camera' when it was taken with Kumpooni's own camera screen,
--     'upload' when it came from the phone's gallery or files.
--   - checks: what the browser found inside an uploaded file, such as an AI label or the
--     name of an editing app. These are hints, never proof that a file is real.
--
-- Who sees what: anyone who has the file's path can read its seal, except the location.
-- Only the person who made the seal sees where it was taken.

-- ---------- 1. Seals ----------

create table if not exists public.media_seals (
  id uuid primary key default gen_random_uuid(),
  sealed_at timestamptz not null default now(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  bucket text not null check (bucket in ('repair-proof', 'shop-chat', 'shop-clips', 'shop-claims')),
  path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint not null check (bytes > 0),
  mime text not null check (length(mime) <= 100),
  source text not null check (source in ('camera', 'upload')),
  context text not null check (context in ('repair', 'slip', 'chat', 'claim')),
  lat double precision check (lat is null or lat between -90 and 90),
  lng double precision check (lng is null or lng between -180 and 180),
  accuracy_m real check (accuracy_m is null or accuracy_m >= 0),
  checks jsonb not null default '{}'::jsonb check (pg_column_size(checks) <= 4096),
  unique (bucket, path)
);
create index if not exists media_seals_user_idx on public.media_seals (user_id, sealed_at desc);

alter table public.media_seals enable row level security;

do $$ begin
  create policy media_seals_own on public.media_seals for select to authenticated
    using (user_id = auth.uid());
exception when duplicate_object then null; end $$;

-- Read only. Seals are made by seal_media() and never changed or deleted by people.
revoke all on public.media_seals from anon, authenticated;
grant select on public.media_seals to authenticated;

-- ---------- 2. Functions ----------

-- Seals a file the caller has uploaded. Fails with:
--   not_uploaded  the file isn't in storage, or someone else uploaded it
--   wrong_size    the size doesn't match the file in storage
--   already_sealed  this path has a seal already (a seal can't be replaced)
drop function if exists public.seal_media(text, text, text, bigint, text, text, text, double precision, double precision, real, jsonb);
create function public.seal_media(
  p_bucket text,
  p_path text,
  p_sha256 text,
  p_bytes bigint,
  p_mime text,
  p_source text,
  p_context text,
  p_lat double precision default null,
  p_lng double precision default null,
  p_accuracy real default null,
  p_checks jsonb default '{}'::jsonb
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_size bigint;
  v_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  select coalesce((o.metadata ->> 'size')::bigint, p_bytes) into v_size
  from storage.objects o
  where o.bucket_id = p_bucket and o.name = p_path
    and (o.owner = auth.uid() or o.owner_id = auth.uid()::text);
  if not found then
    raise exception 'not_uploaded';
  end if;
  if v_size <> p_bytes then
    raise exception 'wrong_size';
  end if;
  if exists (select 1 from public.media_seals s where s.bucket = p_bucket and s.path = p_path) then
    raise exception 'already_sealed';
  end if;
  -- Location only comes as a pair.
  if (p_lat is null) <> (p_lng is null) then
    raise exception 'bad_location';
  end if;

  insert into public.media_seals (bucket, path, sha256, bytes, mime, source, context, lat, lng, accuracy_m, checks, user_id)
  values (p_bucket, p_path, lower(p_sha256), p_bytes, p_mime, p_source, p_context, p_lat, p_lng, p_accuracy,
    coalesce(p_checks, '{}'::jsonb), auth.uid())
  returning sealed_at into v_at;
  return v_at;
end;
$$;

-- Reads the seal for one file. Signed-out visitors can only read seals for photos on a
-- shared job slip. The location comes back only to the person who made the seal.
drop function if exists public.media_seal(text, text);
create function public.media_seal(p_bucket text, p_path text)
returns table (
  sha256 text,
  bytes bigint,
  sealed_at timestamptz,
  source text,
  context text,
  checks jsonb,
  located boolean,
  mine boolean,
  lat double precision,
  lng double precision
)
language sql
stable
security definer
set search_path = public
as $$
  select s.sha256, s.bytes, s.sealed_at, s.source, s.context, s.checks,
    s.lat is not null,
    coalesce(s.user_id = auth.uid(), false),
    case when s.user_id = auth.uid() then s.lat end,
    case when s.user_id = auth.uid() then s.lng end
  from public.media_seals s
  where s.bucket = p_bucket and s.path = p_path
    and (auth.uid() is not null or (p_bucket = 'repair-proof' and public.is_slip_photo(p_path)));
$$;

revoke all on function public.seal_media(text, text, text, bigint, text, text, text, double precision, double precision, real, jsonb) from public, anon;
grant execute on function public.seal_media(text, text, text, bigint, text, text, text, double precision, double precision, real, jsonb) to authenticated;
revoke all on function public.media_seal(text, text) from public;
grant execute on function public.media_seal(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
