-- Friend Status — Supabase schema
-- Paste this into the SQL editor on a fresh project.
-- Safe to run more than once: every object uses IF NOT EXISTS / CREATE OR REPLACE where possible.

-- ─────────────────────────────────────────────────────────────
-- Types
-- ─────────────────────────────────────────────────────────────
do $$ begin
  create type presence_state as enum ('available','away','zone','offline');
exception when duplicate_object then null; end $$;

do $$ begin
  create type visibility as enum ('visible','invisible');
exception when duplicate_object then null; end $$;

-- ─────────────────────────────────────────────────────────────
-- Tables
-- ─────────────────────────────────────────────────────────────
create table if not exists profiles (
  user_id      uuid primary key references auth.users on delete cascade,
  display_name text not null,
  avatar_url   text,
  created_at   timestamptz not null default now()
);

create table if not exists presence (
  user_id           uuid primary key references profiles on delete cascade,
  state             presence_state not null default 'offline',
  visibility        visibility     not null default 'visible',
  focus_active      boolean        not null default false,
  last_heartbeat_at timestamptz    not null default now(),
  updated_at        timestamptz    not null default now()
);

create table if not exists friendships (
  user_id    uuid references profiles on delete cascade,
  friend_id  uuid references profiles on delete cascade,
  status     text not null check (status in ('pending','accepted')),
  created_at timestamptz not null default now(),
  primary key (user_id, friend_id)
);

create table if not exists invites (
  code       text primary key,
  inviter_id uuid not null references profiles,
  expires_at timestamptz not null,
  used_by    uuid references profiles
);

-- ─────────────────────────────────────────────────────────────
-- View: hides invisible users + computes offline on stale heartbeat
-- ─────────────────────────────────────────────────────────────
create or replace view friend_visible_presence as
select
  p.user_id,
  case
    when p.visibility = 'invisible' then 'offline'::presence_state
    when extract(epoch from (now() - p.last_heartbeat_at)) > 90 then 'offline'::presence_state
    else p.state
  end as state,
  case when p.visibility = 'invisible' then null else p.last_heartbeat_at end as last_heartbeat_at
from presence p;

-- ─────────────────────────────────────────────────────────────
-- Row Level Security
-- ─────────────────────────────────────────────────────────────
alter table profiles    enable row level security;
alter table presence    enable row level security;
alter table friendships enable row level security;
alter table invites     enable row level security;

-- profiles: self + accepted friends can read; self writes
drop policy if exists "profiles self+friends read" on profiles;
create policy "profiles self+friends read" on profiles for select
  using (
    user_id = auth.uid()
    or exists (
      select 1 from friendships f
      where f.user_id = auth.uid()
        and f.friend_id = profiles.user_id
        and f.status = 'accepted'
    )
  );

drop policy if exists "profiles self write" on profiles;
create policy "profiles self write" on profiles for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- presence: self read/write; accepted friends read (the view masks invisible)
drop policy if exists "presence self read" on presence;
create policy "presence self read" on presence for select using (user_id = auth.uid());

drop policy if exists "presence friends read" on presence;
create policy "presence friends read" on presence for select using (
  exists (
    select 1 from friendships f
    where f.user_id = auth.uid()
      and f.friend_id = presence.user_id
      and f.status = 'accepted'
  )
);

drop policy if exists "presence self write" on presence;
create policy "presence self write" on presence for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- friendships: only your own outgoing rows
drop policy if exists "friendships self" on friendships;
create policy "friendships self" on friendships for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- invites: inviter manages; any authenticated user can read to redeem
drop policy if exists "invites inviter" on invites;
create policy "invites inviter" on invites for all
  using (inviter_id = auth.uid()) with check (inviter_id = auth.uid());

drop policy if exists "invites read for redeem" on invites;
create policy "invites read for redeem" on invites for select using (auth.role() = 'authenticated');

-- ─────────────────────────────────────────────────────────────
-- Auto-create profiles + presence rows on signup
-- ─────────────────────────────────────────────────────────────
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1), 'Friend')
  )
  on conflict (user_id) do nothing;

  insert into public.presence (user_id) values (new.id)
  on conflict (user_id) do nothing;

  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ─────────────────────────────────────────────────────────────
-- RPC: accept_invite(code) — inserts both friendship directions atomically
-- ─────────────────────────────────────────────────────────────
create or replace function accept_invite(invite_code text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inviter uuid;
  v_me      uuid := auth.uid();
begin
  if v_me is null then
    raise exception 'not authenticated';
  end if;

  select inviter_id into v_inviter
  from invites
  where code = invite_code
    and expires_at > now()
    and used_by is null
  for update;

  if v_inviter is null then
    raise exception 'invalid or expired invite';
  end if;

  if v_inviter = v_me then
    raise exception 'cannot accept your own invite';
  end if;

  insert into friendships (user_id, friend_id, status) values
    (v_me,      v_inviter, 'accepted'),
    (v_inviter, v_me,      'accepted')
  on conflict do nothing;

  update invites set used_by = v_me where code = invite_code;
end $$;

grant execute on function accept_invite(text) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- Realtime: publish presence changes so clients can subscribe
-- ─────────────────────────────────────────────────────────────
alter publication supabase_realtime add table presence;
