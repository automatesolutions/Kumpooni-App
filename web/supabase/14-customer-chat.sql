-- Step 14. Customers talk to shops: messages, calls, meetings, and transcripts that Pooni
-- can search. Run after 13-media-seals.sql, in a new query. Safe to run again.
--
-- Adds:
--   1. Customer chats: a new kind of chat channel, one per customer and shop. Photos,
--      clips, and calls (huddles) work in it the same way as in team chat.
--   2. public.chat_meetings: a call set for a date and time, in any chat.
--   3. public.chat_transcripts: what people said in calls and clips, as text.
--   4. Functions: start_customer_chat(), my_customer_chats(), public_shop(),
--      shops_on_kumpooni(), set_huddle_transcribing(), conversation_record(), and
--      search_conversations().
--
-- Who sees what:
--   - A customer chat: the customer, and the shop's members, admins, and owners. Not guests.
--   - Nobody can delete someone else's message in a customer chat, not even a shop admin,
--     so the chat stays a fair record for both sides.
--   - Transcripts: the same people who can read the chat. Each person's voice is turned
--     into text only on their own device, and only after they turn it on.

-- ---------- Settings ----------
-- customer_chat_unverified: let customers message shops that aren't verified yet. On while
-- you test. Turn it off before launch, so only verified shops get customer messages.

alter table public.business_settings
  add column if not exists customer_chat_unverified boolean not null default true;

-- ---------- 1. Customer chats ----------

alter table public.chat_channels add column if not exists customer_id uuid references auth.users(id) on delete cascade;
-- When the customer agreed that the chat is saved in their repair history.
alter table public.chat_channels add column if not exists customer_consent_at timestamptz;

alter table public.chat_channels drop constraint if exists chat_channels_kind_check;
alter table public.chat_channels add constraint chat_channels_kind_check
  check (kind in ('channel', 'dm', 'lead', 'customer'));
alter table public.chat_channels drop constraint if exists chat_channels_customer_check;
alter table public.chat_channels add constraint chat_channels_customer_check
  check ((kind = 'customer') = (customer_id is not null));

create unique index if not exists chat_channels_customer_idx
  on public.chat_channels (org_id, customer_id) where kind = 'customer';
create index if not exists chat_channels_customer_user_idx
  on public.chat_channels (customer_id) where kind = 'customer';

-- The step 9 rule, plus customer chats.
create or replace function public.chat_can_read(channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.chat_channels c
    where c.id = channel
      and (
        (c.kind = 'customer' and (c.customer_id = auth.uid() or public.shop_can(c.org_id, 'member')))
        or (public.shop_role(c.org_id) is not null and (
          (c.kind = 'channel' and not c.is_private and public.shop_can(c.org_id, 'member'))
          or (c.kind = 'lead' and public.lead_visible(c.lead_id))
          or (c.kind in ('channel', 'dm')
            and exists (select 1 from public.chat_members m where m.channel_id = c.id and m.user_id = auth.uid()))
        ))
      )
  );
$$;

-- The step 12 guard, plus: in a customer chat, only the author can change or delete a message.
create or replace function public.chat_messages_guard()
returns trigger
language plpgsql
as $$
declare
  v_channel record;
begin
  if tg_op = 'INSERT' then
    select * into v_channel from public.chat_channel_meta(new.channel_id);
    if v_channel.archived_at is not null then
      raise exception 'channel_archived';
    end if;
    new.org_id := v_channel.org_id;
    if public.is_client_request() then
      new.author_id := auth.uid();
      new.created_at := now();
      new.edited_at := null;
      new.deleted_at := null;
    end if;
    if new.attachment_path is null then
      new.attachment_kind := null;
    else
      new.attachment_kind := coalesce(new.attachment_kind, 'photo');
      if new.attachment_path not like new.org_id::text || '/' || new.channel_id::text || '/%' then
        raise exception 'bad_attachment';
      end if;
      if new.attachment_kind = 'clip' and not exists (
        select 1 from public.chat_clips c where c.path = new.attachment_path and c.channel_id = new.channel_id
      ) then
        raise exception 'bad_attachment';
      end if;
    end if;
    return new;
  end if;

  if public.is_client_request() then
    if new.channel_id <> old.channel_id or new.org_id <> old.org_id or new.author_id is distinct from old.author_id
       or new.created_at <> old.created_at or new.attachment_path is distinct from old.attachment_path
       or new.attachment_kind is distinct from old.attachment_kind then
      raise exception 'message_locked';
    end if;
    if old.deleted_at is not null then
      raise exception 'message_deleted';
    end if;
    if old.author_id is distinct from auth.uid()
       and (select kind from public.chat_channel_meta(old.channel_id)) = 'customer' then
      raise exception 'not_yours';
    end if;
    if new.deleted_at is not null then
      new.body := null;
      new.deleted_at := now();
    elsif old.author_id is distinct from auth.uid() then
      raise exception 'not_yours';
    elsif new.body is distinct from old.body then
      new.edited_at := now();
    end if;
  end if;
  return new;
end;
$$;

-- ---------- 2. Meetings ----------

create table if not exists public.chat_meetings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  org_id uuid not null references public.shop_orgs(id) on delete cascade,
  starts_at timestamptz not null,
  minutes integer not null default 30 check (minutes between 15 and 240),
  title text check (title is null or length(trim(title)) between 1 and 120),
  note text check (note is null or length(note) <= 1000),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  canceled_at timestamptz
);
create index if not exists chat_meetings_channel_idx on public.chat_meetings (channel_id, starts_at);
create index if not exists chat_meetings_org_idx on public.chat_meetings (org_id, starts_at);

create or replace function public.chat_meetings_guard()
returns trigger
language plpgsql
as $$
declare
  v_channel record;
begin
  if tg_op = 'INSERT' then
    select * into v_channel from public.chat_channel_meta(new.channel_id);
    if v_channel.archived_at is not null then
      raise exception 'channel_archived';
    end if;
    new.org_id := v_channel.org_id;
    if public.is_client_request() then
      new.created_by := auth.uid();
      new.created_at := now();
      new.canceled_at := null;
    end if;
  elsif public.is_client_request() then
    if new.channel_id <> old.channel_id or new.org_id <> old.org_id
       or new.created_by is distinct from old.created_by or new.created_at <> old.created_at then
      raise exception 'meeting_locked';
    end if;
    if old.canceled_at is not null then
      raise exception 'meeting_canceled';
    end if;
    if new.canceled_at is not null then
      new.canceled_at := now();
    end if;
  end if;
  if public.is_client_request() and new.canceled_at is null
     and (tg_op = 'INSERT' or new.starts_at is distinct from old.starts_at)
     and (new.starts_at < now() - interval '5 minutes' or new.starts_at > now() + interval '180 days') then
    raise exception 'bad_meeting_time' using hint = 'Pick a time from now up to 6 months ahead.';
  end if;
  return new;
end;
$$;
drop trigger if exists chat_meetings_guard on public.chat_meetings;
create trigger chat_meetings_guard before insert or update on public.chat_meetings
  for each row execute function public.chat_meetings_guard();

alter table public.chat_meetings enable row level security;

-- Both sides can set, move, or cancel a meeting. Nobody can delete one.
do $$ begin
  create policy chat_meetings_read on public.chat_meetings for select to authenticated
    using (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy chat_meetings_add on public.chat_meetings for insert to authenticated
    with check (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy chat_meetings_change on public.chat_meetings for update to authenticated
    using (public.chat_can_read(channel_id)) with check (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;

revoke all on public.chat_meetings from anon;
grant select, insert, update on public.chat_meetings to authenticated;

-- ---------- 3. Transcripts ----------

alter table public.huddle_people add column if not exists transcribing boolean not null default false;

create table if not exists public.chat_transcripts (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  channel_id uuid not null references public.chat_channels(id) on delete cascade,
  org_id uuid not null references public.shop_orgs(id) on delete cascade,
  source text not null check (source in ('call', 'clip')),
  huddle_id uuid references public.huddles(id) on delete set null,
  message_id uuid references public.chat_messages(id) on delete cascade,
  speaker_id uuid default auth.uid() references auth.users(id) on delete set null,
  text text not null check (length(trim(text)) between 1 and 4000),
  lang text check (lang is null or lang ~ '^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$'),
  said_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('simple', text)) stored,
  check (source <> 'clip' or message_id is not null)
);
create index if not exists chat_transcripts_channel_idx on public.chat_transcripts (channel_id, said_at);
create unique index if not exists chat_transcripts_clip_idx on public.chat_transcripts (message_id) where source = 'clip';
create index if not exists chat_transcripts_search_idx on public.chat_transcripts using gin (search);
create index if not exists chat_messages_search_idx
  on public.chat_messages using gin (to_tsvector('simple', coalesce(body, '')));

-- A call line comes from someone in that call right now, who turned on transcribing.
-- A clip transcript comes from the person who sent the clip.
-- Runs as the caller (not security definer), so is_client_request() sees who is asking.
create or replace function public.chat_transcripts_guard()
returns trigger
language plpgsql
as $$
begin
  new.org_id := public.chat_channel_org(new.channel_id);
  if public.is_client_request() then
    new.speaker_id := auth.uid();
    new.said_at := now();
    new.created_at := now();
    if new.source = 'call' then
      new.message_id := null;
      if new.huddle_id is null or not exists (
        select 1 from public.huddles h
        join public.huddle_people p on p.huddle_id = h.id and p.user_id = auth.uid()
        where h.id = new.huddle_id and h.channel_id = new.channel_id and h.ended_at is null
          and p.left_at is null and p.transcribing
      ) then
        raise exception 'not_transcribing';
      end if;
    else
      new.huddle_id := null;
      if not exists (
        select 1 from public.chat_messages m
        where m.id = new.message_id and m.channel_id = new.channel_id and m.author_id = auth.uid()
          and m.attachment_kind = 'clip' and m.deleted_at is null
      ) then
        raise exception 'not_yours';
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists chat_transcripts_guard on public.chat_transcripts;
create trigger chat_transcripts_guard before insert on public.chat_transcripts
  for each row execute function public.chat_transcripts_guard();

-- Deleting a clip's message deletes its transcript too.
create or replace function public.chat_messages_drop_transcript()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    delete from public.chat_transcripts where message_id = old.id;
  end if;
  return new;
end;
$$;
drop trigger if exists chat_messages_drop_transcript on public.chat_messages;
create trigger chat_messages_drop_transcript after update on public.chat_messages
  for each row execute function public.chat_messages_drop_transcript();

alter table public.chat_transcripts enable row level security;

do $$ begin
  create policy chat_transcripts_read on public.chat_transcripts for select to authenticated
    using (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;
do $$ begin
  create policy chat_transcripts_add on public.chat_transcripts for insert to authenticated
    with check (public.chat_can_read(channel_id));
exception when duplicate_object then null; end $$;
-- People can remove what they said. Nobody can change it.
do $$ begin
  create policy chat_transcripts_remove on public.chat_transcripts for delete to authenticated
    using (speaker_id = auth.uid());
exception when duplicate_object then null; end $$;

revoke all on public.chat_transcripts from anon;
grant select, insert, delete on public.chat_transcripts to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.chat_meetings;
  end if;
exception when duplicate_object then null; end $$;
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.chat_transcripts;
  end if;
exception when duplicate_object then null; end $$;

-- ---------- 4. Functions ----------

-- A person's display name, the same way chat_people() builds it.
create or replace function public.person_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(u.raw_user_meta_data ->> 'full_name',
    nullif(trim(concat_ws(' ', u.raw_user_meta_data ->> 'first_name', u.raw_user_meta_data ->> 'last_name')), ''),
    split_part(u.email::text, '@', 1))
  from auth.users u where u.id = p_user;
$$;
revoke all on function public.person_name(uuid) from public, anon, authenticated;

-- A shop's public page: name, city, what it fixes, and whether customers can message it.
drop function if exists public.public_shop(uuid);
create function public.public_shop(p_org uuid)
returns table (id uuid, name text, city text, categories text[], verification_status text, messaging boolean)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.name, o.city, o.categories, o.verification_status,
    o.verification_status = 'verified' or coalesce((select s.customer_chat_unverified from public.business_settings s), false)
  from public.shop_orgs o where o.id = p_org;
$$;

-- Which Google places are shops on Kumpooni. Top shops uses it to show Message and Call.
drop function if exists public.shops_on_kumpooni(text[]);
create function public.shops_on_kumpooni(p_place_ids text[])
returns table (place_id text, org_id uuid, name text, verification_status text, messaging boolean)
language sql
stable
security definer
set search_path = public
as $$
  select o.place_id, o.id, o.name, o.verification_status,
    o.verification_status = 'verified' or coalesce((select s.customer_chat_unverified from public.business_settings s), false)
  from public.shop_orgs o
  where o.place_id = any (p_place_ids[1:60]);
$$;

-- Opens the caller's chat with a shop, made the first time. p_consent must be true the
-- first time: the customer agreed that the chat is saved in their repair history.
drop function if exists public.start_customer_chat(uuid, boolean);
create function public.start_customer_chat(p_org uuid, p_consent boolean default false)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
begin
  if auth.uid() is null then
    raise exception 'not_allowed';
  end if;
  select id into v_id from public.chat_channels
  where org_id = p_org and kind = 'customer' and customer_id = auth.uid();
  if v_id is not null then
    return v_id;
  end if;

  select verification_status into v_status from public.shop_orgs where id = p_org;
  if not found then
    raise exception 'shop_not_found';
  end if;
  if v_status <> 'verified'
     and not coalesce((select s.customer_chat_unverified from public.business_settings s), false) then
    raise exception 'shop_not_verified';
  end if;
  if not coalesce(p_consent, false) then
    raise exception 'consent_needed';
  end if;

  insert into public.chat_channels (org_id, kind, customer_id, customer_consent_at, created_by)
  values (p_org, 'customer', auth.uid(), now(), auth.uid())
  on conflict (org_id, customer_id) where kind = 'customer' do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.chat_channels
    where org_id = p_org and kind = 'customer' and customer_id = auth.uid();
  end if;
  return v_id;
end;
$$;

-- The caller's chats with shops, newest first, for their inbox.
drop function if exists public.my_customer_chats();
create function public.my_customer_chats()
returns table (
  id uuid, org_id uuid, shop_name text, city text, verification_status text,
  last_message_at timestamptz, last_body text, unread integer, next_meeting_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.org_id, o.name, o.city, o.verification_status, c.last_message_at,
    (select coalesce(m.body, case m.attachment_kind when 'clip' then 'Video clip' else 'Photo' end)
      from public.chat_messages m where m.channel_id = c.id and m.deleted_at is null
      order by m.created_at desc limit 1),
    (select count(*)::int from public.chat_messages x
      where x.channel_id = c.id and x.deleted_at is null and x.author_id is distinct from auth.uid()
        and x.created_at > coalesce(r.last_read_at, '-infinity')),
    (select min(t.starts_at) from public.chat_meetings t
      where t.channel_id = c.id and t.canceled_at is null
        and t.starts_at + make_interval(mins => t.minutes) > now())
  from public.chat_channels c
  join public.shop_orgs o on o.id = c.org_id
  left join public.chat_reads r on r.channel_id = c.id and r.user_id = auth.uid()
  where c.kind = 'customer' and c.customer_id = auth.uid()
  order by coalesce(c.last_message_at, c.created_at) desc;
$$;

-- The step 9 list, plus the customer in customer chats.
drop function if exists public.my_chat_channels(uuid);
create function public.my_chat_channels(org uuid)
returns table (
  id uuid, kind text, name text, topic text, is_private boolean, lead_id uuid, lead_title text,
  other_user_id uuid, archived_at timestamptz, last_message_at timestamptz, unread integer, customer_id uuid
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.kind, c.name, c.topic, c.is_private, c.lead_id, l.title,
    case when c.kind = 'dm' then
      (select m.user_id from public.chat_members m where m.channel_id = c.id and m.user_id <> auth.uid() limit 1)
    end,
    c.archived_at, c.last_message_at,
    (select count(*)::int from public.chat_messages x
      where x.channel_id = c.id and x.deleted_at is null and x.author_id is distinct from auth.uid()
        and x.created_at > coalesce(r.last_read_at, '-infinity')),
    c.customer_id
  from public.chat_channels c
  left join public.leads l on l.id = c.lead_id
  left join public.chat_reads r on r.channel_id = c.id and r.user_id = auth.uid()
  where c.org_id = org and public.chat_can_read(c.id)
    -- A shop owner testing their own shop as a customer sees that chat in their inbox only.
    and not (c.kind = 'customer' and c.customer_id = auth.uid() and not public.shop_can(org, 'member'))
  order by c.kind, coalesce(c.last_message_at, c.created_at) desc;
$$;

-- The step 9 list, plus customers. People in the shop see the customers who wrote to it.
-- A customer sees the shop's names (never emails) and themself.
drop function if exists public.chat_people(uuid);
create function public.chat_people(org uuid)
returns table (user_id uuid, role text, name text, avatar_url text)
language sql
stable
security definer
set search_path = public
as $$
  with me as (
    select public.shop_role(org) is not null as in_shop,
      public.shop_can(org, 'member') as member,
      exists (select 1 from public.chat_channels c
        where c.org_id = org and c.kind = 'customer' and c.customer_id = auth.uid()) as customer
  )
  select p.user_id, p.role, p.name, p.avatar_url from (
    select m.user_id, m.role, public.person_name(m.user_id) as name,
      coalesce(u.raw_user_meta_data ->> 'img_url', u.raw_user_meta_data ->> 'avatar_url') as avatar_url,
      public.shop_role_rank(m.role) as rank, m.created_at as since
    from public.shop_members m
    join auth.users u on u.id = m.user_id, me
    where m.org_id = org and (me.in_shop or me.customer)
    union all
    select c.customer_id, 'customer', public.person_name(c.customer_id),
      coalesce(u.raw_user_meta_data ->> 'img_url', u.raw_user_meta_data ->> 'avatar_url'),
      0, c.created_at
    from public.chat_channels c
    join auth.users u on u.id = c.customer_id, me
    where c.org_id = org and c.kind = 'customer' and (me.member or c.customer_id = auth.uid())
      and not exists (select 1 from public.shop_members sm where sm.org_id = org and sm.user_id = c.customer_id)
  ) p
  order by p.rank desc, p.since;
$$;

-- Turns transcribing on or off for the caller in a call they're in.
drop function if exists public.set_huddle_transcribing(uuid, boolean);
create function public.set_huddle_transcribing(p_huddle uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.huddle_people set transcribing = coalesce(p_on, false)
  where huddle_id = p_huddle and user_id = auth.uid() and left_at is null;
  if not found then
    raise exception 'not_in_huddle';
  end if;
end;
$$;

-- Everything said in one chat, as text, oldest first: messages, clip and call transcripts,
-- and meetings. This is what Pooni reads. kind: message, photo, clip, clip_said, call, meeting.
drop function if exists public.conversation_record(uuid);
create function public.conversation_record(p_channel uuid)
returns table (at timestamptz, kind text, speaker_id uuid, speaker_name text, text text, ref text)
language sql
stable
security definer
set search_path = public
as $$
  select * from (
    select m.created_at, case when m.attachment_kind = 'clip' then 'clip'
        when m.attachment_path is not null then 'photo' else 'message' end,
      m.author_id, public.person_name(m.author_id), coalesce(m.body, ''), m.id::text
    from public.chat_messages m
    where m.channel_id = p_channel and m.deleted_at is null
    union all
    select t.said_at, case t.source when 'clip' then 'clip_said' else 'call' end,
      t.speaker_id, public.person_name(t.speaker_id), t.text,
      coalesce(t.message_id::text, t.huddle_id::text)
    from public.chat_transcripts t
    where t.channel_id = p_channel
    union all
    select g.created_at, 'meeting', g.created_by, public.person_name(g.created_by),
      case when g.canceled_at is not null then 'Canceled the meeting for ' else 'Set a meeting for ' end
        || to_char(g.starts_at at time zone 'Asia/Manila', 'Dy DD Mon YYYY HH12:MI AM')
        || ', ' || g.minutes || ' minutes' || coalesce(': ' || g.title, ''),
      g.id::text
    from public.chat_meetings g
    where g.channel_id = p_channel
  ) r (at, kind, speaker_id, speaker_name, text, ref)
  where public.chat_can_read(p_channel)
  order by r.at
  limit 3000;
$$;

-- Searches what was said in the caller's customer chats, best match first. Pooni uses it.
drop function if exists public.search_conversations(text, integer);
create function public.search_conversations(p_query text, p_limit integer default 8)
returns table (
  channel_id uuid, org_id uuid, shop_name text, kind text, at timestamptz,
  speaker_name text, text text, rank real
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query tsquery;
  v_words text;
begin
  select string_agg(distinct w || ':*', ' | ') into v_words
  from regexp_split_to_table(lower(coalesce(p_query, '')), '[^[:alnum:]]+') w
  where length(w) > 2 and w not in (
    'the', 'and', 'what', 'did', 'does', 'how', 'when', 'who', 'was', 'were', 'that', 'this', 'with', 'for',
    'about', 'you', 'your', 'our', 'they', 'them', 'shop', 'said', 'say', 'ano', 'ang', 'mga', 'sabi', 'kay',
    'nga', 'yung', 'iyong', 'naman', 'ba', 'kami', 'kayo', 'sila', 'ako'
  );
  if v_words is null then
    return;
  end if;
  v_query := to_tsquery('simple', v_words);

  return query
  select x.channel_id, x.org_id, o.name, x.kind, x.at, public.person_name(x.speaker_id), x.text,
    ts_rank(x.doc, v_query)
  from (
    select m.channel_id, m.org_id, 'message'::text as kind, m.created_at as at, m.author_id as speaker_id,
      m.body as text, to_tsvector('simple', coalesce(m.body, '')) as doc
    from public.chat_messages m
    join public.chat_channels c on c.id = m.channel_id and c.kind = 'customer'
    where m.deleted_at is null and to_tsvector('simple', coalesce(m.body, '')) @@ v_query
    union all
    select t.channel_id, t.org_id, t.source, t.said_at, t.speaker_id, t.text, t.search
    from public.chat_transcripts t
    join public.chat_channels c on c.id = t.channel_id and c.kind = 'customer'
    where t.search @@ v_query
  ) x
  join public.shop_orgs o on o.id = x.org_id
  where public.chat_can_read(x.channel_id)
  order by ts_rank(x.doc, v_query) desc, x.at desc
  limit least(greatest(coalesce(p_limit, 8), 1), 30);
end;
$$;

revoke all on function
  public.public_shop(uuid), public.shops_on_kumpooni(text[]), public.start_customer_chat(uuid, boolean),
  public.my_customer_chats(), public.my_chat_channels(uuid), public.chat_people(uuid),
  public.set_huddle_transcribing(uuid, boolean), public.conversation_record(uuid),
  public.search_conversations(text, integer)
from public;
grant execute on function public.public_shop(uuid), public.shops_on_kumpooni(text[]) to anon, authenticated;
grant execute on function
  public.start_customer_chat(uuid, boolean), public.my_customer_chats(), public.my_chat_channels(uuid),
  public.chat_people(uuid), public.set_huddle_transcribing(uuid, boolean), public.conversation_record(uuid),
  public.search_conversations(text, integer)
to authenticated;

notify pgrst, 'reload schema';
