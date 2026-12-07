-- "Provocateur and answerer": one account asks a question in a chat, a second one answers it with a recommendation.
create table if not exists provocation_scenarios (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category_id uuid references categories(id) on delete set null,
  -- Situation to ask about and what the answerer recommends (product, contact, service).
  brief text not null default '',
  asker_account_ids uuid[] not null default '{}',
  answerer_account_ids uuid[] not null default '{}',
  answer_delay_min integer not null default 3,
  answer_delay_max integer not null default 15,
  chat_cooldown_days integer not null default 14,
  daily_limit integer not null default 20,
  model text not null default '',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists provocations (
  id uuid primary key default gen_random_uuid(),
  scenario_id uuid not null references provocation_scenarios(id) on delete cascade,
  catalog_chat_id uuid references catalog_chats(id) on delete set null,
  chat_link text not null,
  chat_title text not null default '',
  chat_telegram_id text,
  status text not null default 'scheduled' check (status in ('scheduled', 'asked', 'done', 'failed', 'cancelled')),
  scheduled_at timestamptz not null default now(),
  asker_account_id uuid references telegram_accounts(id) on delete set null,
  answerer_account_id uuid references telegram_accounts(id) on delete set null,
  question text,
  answer text,
  asked_message_id bigint,
  answer_due_at timestamptz,
  asked_at timestamptz,
  answered_at timestamptz,
  error text,
  attempts integer not null default 0,
  locked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists provocations_due_idx on provocations (status, scheduled_at) where status = 'scheduled';
create index if not exists provocations_answer_idx on provocations (status, answer_due_at) where status = 'asked';
create index if not exists provocations_scenario_idx on provocations (scenario_id, created_at desc);
create index if not exists provocations_chat_idx on provocations (chat_link, created_at desc);

-- Controlled vocabulary for the chat catalog; the AI only picks from these lists.
create table if not exists chat_tags (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);
create table if not exists chat_regions (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  created_at timestamptz not null default now()
);
create table if not exists catalog_chat_tags (
  catalog_chat_id uuid not null references catalog_chats(id) on delete cascade,
  tag_id uuid not null references chat_tags(id) on delete cascade,
  source text not null default 'ai' check (source in ('ai', 'manual')),
  primary key (catalog_chat_id, tag_id)
);
create index if not exists catalog_chat_tags_tag_idx on catalog_chat_tags (tag_id);
alter table catalog_chats add column if not exists region_id uuid references chat_regions(id) on delete set null;
alter table catalog_chats add column if not exists tagged_at timestamptz;
alter table catalog_chats add column if not exists tag_error text;
create index if not exists catalog_chats_region_idx on catalog_chats (region_id) where region_id is not null;
