-- CLASSIC NEHY BOT automation rules
-- Run this once in the Supabase SQL Editor before deploying the automation API.
create table if not exists public.bot_automation_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  trigger_text text not null check (char_length(trigger_text) between 1 and 80),
  response_text text not null check (char_length(response_text) between 1 and 1000),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists bot_automation_rules_user_idx
  on public.bot_automation_rules(user_id, created_at desc);

create unique index if not exists bot_automation_rules_user_trigger_idx
  on public.bot_automation_rules(user_id, lower(trigger_text));

alter table public.bot_automation_rules enable row level security;

-- The backend uses the Supabase service-role key and verifies each user
-- with the access token before reading or changing that user's rows.
