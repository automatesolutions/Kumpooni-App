-- Step 15. Pooni summaries of a chat with a shop, written by Claude Haiku 5.5.
-- Run after 14-customer-chat.sql, in a new query. Safe to run again.
--
-- Adds:
--   1. public.chat_summaries: one row each time Pooni summarizes a chat. Only the
--      summarize-chat edge function writes them (with the service role key). Nobody
--      can change or delete one from the app.
--   2. Daily limits in business_settings, so the AI bill has a ceiling:
--      pooni_summaries_per_person (default 10 a day) and pooni_summaries_per_day
--      (default 300 a day for the whole app). At about $0.002 a summary, 300 a day is
--      at most about $0.60 a day.
--
-- Who sees what: the same people who can read the chat (chat_can_read, step 14).

alter table public.business_settings
  add column if not exists pooni_summaries_per_person integer not null default 10
    check (pooni_summaries_per_person between 0 and 200);
alter table public.business_settings
  add column if not exists pooni_summaries_per_day integer not null default 300
    check (pooni_summaries_per_day between 0 and 10000);

create table if not exists public.chat_summaries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  org_id uuid not null references public.shop_orgs(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  -- The time of the last line in the record when Pooni read it. A newer line means
  -- the summary is out of date.
  up_to timestamptz not null,
  lines integer not null check (lines >= 0),
  model text not null,
  summary text not null check (length(summary) between 1 and 4000),
  agreed text[] not null default '{}',
  prices text[] not null default '{}',
  next_steps text[] not null default '{}',
  open_questions text[] not null default '{}',
  input_tokens integer,
  output_tokens integer
);
create index if not exists chat_summaries_channel_idx on public.chat_summaries (channel_id, created_at desc);
create index if not exists chat_summaries_person_idx on public.chat_summaries (created_by, created_at desc);
create index if not exists chat_summaries_day_idx on public.chat_summaries (created_at desc);

alter table public.chat_summaries enable row level security;

do $$ begin
  create policy chat_summaries_read on public.chat_summaries for select to authenticated
    using (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;

revoke all on public.chat_summaries from anon, authenticated;
grant select on public.chat_summaries to authenticated;
grant all on public.chat_summaries to service_role;

-- The limits, for the edge function. Service role only.
drop function if exists public.pooni_summary_room(uuid);
create function public.pooni_summary_room(p_user uuid)
returns table (person_left integer, app_left integer)
language sql
stable
security definer
set search_path = public
as $$
  select
    greatest(s.pooni_summaries_per_person - (select count(*)::int from public.chat_summaries c
      where c.created_by = p_user and c.created_at > now() - interval '1 day'), 0),
    greatest(s.pooni_summaries_per_day - (select count(*)::int from public.chat_summaries c
      where c.created_at > now() - interval '1 day'), 0)
  from public.business_settings s;
$$;
revoke all on function public.pooni_summary_room(uuid) from public, anon, authenticated;
grant execute on function public.pooni_summary_room(uuid) to service_role;

notify pgrst, 'reload schema';
