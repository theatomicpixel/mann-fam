-- Run this in your Supabase SQL Editor (https://supabase.com/dashboard → SQL Editor)

create table events (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  date date not null,
  time text not null,
  ampm text not null check (ampm in ('AM', 'PM')),
  who text[] default '{}',
  location text,
  created_at timestamptz default now()
);

-- Enable Row Level Security (required by Supabase)
alter table events enable row level security;

-- Allow all operations for now (tighten later if needed)
create policy "Allow all" on events for all using (true) with check (true);