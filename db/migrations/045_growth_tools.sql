-- Lead sorting, invites, join activity, contact bases with campaigns and VK parsing.
-- Each category keeps the new settings as JSON documents; empty documents keep the current behaviour.
alter table categories add column if not exists lead_analysis jsonb not null default '{}'::jsonb;
alter table categories add column if not exists invite_settings jsonb not null default '{}'::jsonb;
alter table categories add column if not exists base_check jsonb not null default '{}'::jsonb;
alter table categories add column if not exists vk_settings jsonb not null default '{}'::jsonb;

-- ───── Lead sorting ─────
alter table applications add column if not exists analysis jsonb;
alter table applications add column if not exists analyzed_at timestamptz;
alter table applications add column if not exists analysis_error text;
alter table applications add column if not exists base_hit text;
create index if not exists applications_unanalyzed_idx on applications (created_at desc) where analyzed_at is null;
create index if not exists applications_analysis_side_idx on applications (category_id, (analysis->>'side')) where analysis is not null;

create table if not exists lead_pairs (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references categories(id) on delete cascade,
  buyer_application_id uuid not null references applications(id) on delete cascade,
  seller_application_id uuid not null references applications(id) on delete cascade,
  score integer not null default 0,
  reason text not null default '',
  status text not null default 'new' check (status in ('new', 'contacted', 'dismissed')),
  created_at timestamptz not null default now(),
  unique (buyer_application_id, seller_application_id)
);
create index if not exists lead_pairs_category_idx on lead_pairs (category_id, created_at desc);

-- ───── Contact bases ─────
create table if not exists lead_bases (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists lead_base_entries (
  id uuid primary key default gen_random_uuid(),
  base_id uuid not null references lead_bases(id) on delete cascade,
  kind text not null check (kind in ('username', 'phone', 'user_id')),
  value text not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  unique (base_id, kind, value)
);
create index if not exists lead_base_entries_value_idx on lead_base_entries (kind, value);

create table if not exists base_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  base_id uuid not null references lead_bases(id) on delete cascade,
  mode text not null check (mode in ('message', 'invite')),
  account_ids uuid[] not null default '{}',
  template text not null default '',
  prompt text not null default '',
  model text not null default '',
  target text not null default '',
  daily_limit_per_account integer not null default 20,
  delay_min_seconds integer not null default 60,
  delay_max_seconds integer not null default 180,
  enabled boolean not null default false,
  next_run_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists base_campaign_targets (
  campaign_id uuid not null references base_campaigns(id) on delete cascade,
  entry_id uuid not null references lead_base_entries(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed', 'skipped')),
  account_id uuid references telegram_accounts(id) on delete set null,
  text text,
  error text,
  attempts integer not null default 0,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (campaign_id, entry_id)
);
create index if not exists base_campaign_targets_queue_idx on base_campaign_targets (campaign_id, status);

-- ───── Invites (from leads of a category or from a base campaign) ─────
create table if not exists invite_tasks (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references categories(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  target text not null,
  mode text not null default 'add' check (mode in ('add', 'link')),
  account_id uuid references telegram_accounts(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed', 'skipped')),
  error text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (application_id, target)
);
create index if not exists invite_tasks_queue_idx on invite_tasks (status, next_attempt_at);

-- ───── Activity right after a mass join ─────
alter table catalog_assignments add column if not exists activity_at timestamptz;
alter table catalog_assignments add column if not exists activity_note text;

-- ───── VK ─────
create table if not exists vk_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token_encrypted text not null,
  vk_user_id bigint,
  roles text[] not null default '{parser}',
  status text not null default 'active' check (status in ('active', 'error', 'disabled')),
  last_error text,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists vk_sources (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  screen_name text not null,
  group_id bigint,
  title text,
  include_comments boolean not null default true,
  last_post_id bigint not null default 0,
  status text not null default 'active' check (status in ('active', 'error', 'paused')),
  last_error text,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (category_id, screen_name)
);

create table if not exists vk_leads (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references categories(id) on delete cascade,
  source_id uuid references vk_sources(id) on delete cascade,
  owner_id bigint not null,
  post_id bigint not null,
  comment_id bigint,
  author_id bigint,
  author_name text not null default '',
  text text not null,
  url text not null,
  posted_at timestamptz,
  status text not null default 'new' check (status in ('new', 'rejected', 'replied', 'failed', 'dismissed')),
  reason text,
  reply_text text,
  replied_by uuid references vk_accounts(id) on delete set null,
  replied_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists vk_leads_item_uidx on vk_leads (source_id, post_id, coalesce(comment_id, 0));
create index if not exists vk_leads_category_idx on vk_leads (category_id, created_at desc);

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging',
  'report_agent', 'reply_check', 'lead_analysis', 'base_message', 'vk_check', 'vk_reply', 'join_comment'));
