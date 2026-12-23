-- CLASSIC NEHY BOT: customer experience and AI personality settings
-- Run this migration in the Supabase SQL editor before deploying the matching app code.

alter table public.bot_settings
  add column if not exists welcome_enabled boolean not null default false,
  add column if not exists away_enabled boolean not null default false,
  add column if not exists welcome_message text not null default 'Hello! Thanks for messaging. How can I help you?',
  add column if not exists away_message text not null default 'Thanks for your message. I am currently away and will reply when I am available.',
  add column if not exists ai_personality text not null default 'friendly';

alter table public.bot_settings
  drop constraint if exists bot_settings_ai_personality_check;

alter table public.bot_settings
  add constraint bot_settings_ai_personality_check
  check (ai_personality in ('friendly', 'professional', 'concise', 'swahili'));


alter table public.bot_settings enable row level security;
