-- Раскачка каналов: аккаунты подписываются, смотрят посты, ставят реакции и комментируют — медленно и с разбросом.
create table if not exists boost_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  channel_link text not null,
  channel_title text not null default '',
  -- Без префикса -100. access_hash у каждого аккаунта свой, он хранится в boost_members.
  channel_id text,
  enabled boolean not null default true,
  settings jsonb not null default '{}'::jsonb,
  -- День (по часовому поясу панели), на который уже запланированы просмотры, реакции и комментарии.
  planned_day date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists boost_members (
  campaign_id uuid not null references boost_campaigns(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  access_hash text not null,
  joined_at timestamptz not null default now(),
  primary key (campaign_id, account_id)
);
create index if not exists boost_members_account_idx on boost_members (account_id);

create table if not exists boost_tasks (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references boost_campaigns(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  action text not null check (action in ('subscribe', 'view', 'react', 'comment')),
  status text not null default 'scheduled' check (status in ('scheduled', 'done', 'failed', 'skipped', 'cancelled')),
  plan_day date,
  scheduled_at timestamptz not null,
  post_id bigint,
  detail text,
  error text,
  attempts int not null default 0,
  locked_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists boost_tasks_due_idx on boost_tasks (scheduled_at) where status = 'scheduled';
create index if not exists boost_tasks_campaign_idx on boost_tasks (campaign_id, created_at desc);
create index if not exists boost_tasks_account_idx on boost_tasks (account_id, action, plan_day);
-- Одна подписка на канал на аккаунт и не больше одного действия каждого вида в день.
create unique index if not exists boost_tasks_subscribe_uidx on boost_tasks (campaign_id, account_id) where action = 'subscribe' and status in ('scheduled', 'done');
create unique index if not exists boost_tasks_daily_uidx on boost_tasks (campaign_id, account_id, action, plan_day) where plan_day is not null;

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging',
  'report_agent', 'reply_check', 'lead_analysis', 'base_message', 'vk_check', 'vk_reply', 'join_comment', 'chat_activity', 'channel_boost'));
