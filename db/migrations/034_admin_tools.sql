-- Chats a category stopped listening to. Keyed by Telegram id: the same chat can exist once per account.
create table if not exists category_chat_exclusions (
  category_id uuid not null references categories(id) on delete cascade,
  telegram_id text not null,
  title text not null default '',
  created_at timestamptz not null default now(),
  primary key (category_id, telegram_id)
);

-- Replies from @SpamBot: the only reliable way to learn about an account's spam restriction.
create table if not exists account_spam_checks (
  id bigserial primary key,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  checked_at timestamptz not null default now(),
  status text not null check (status in ('clean', 'limited', 'unknown')),
  limited_until timestamptz,
  reply text not null default ''
);
create index if not exists account_spam_checks_account_idx on account_spam_checks (account_id, checked_at desc);

-- Chat discovery runs through a Telegram account (worker command) or the TGStat API.
create table if not exists chat_searches (
  id uuid primary key default gen_random_uuid(),
  query text not null,
  source text not null check (source in ('telegram', 'tgstat')),
  account_id uuid references telegram_accounts(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  error text,
  results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists chat_searches_created_idx on chat_searches (created_at desc);

-- One row per Lolzteam Market purchase; drives the automatic Telegram login step by step.
create table if not exists lolz_purchases (
  id uuid primary key default gen_random_uuid(),
  item_id bigint not null unique,
  title text not null default '',
  origin text not null default '',
  price numeric not null default 0,
  currency text not null default 'rub',
  phone text,
  password_encrypted text,
  proxy_url text,
  category_id uuid references categories(id) on delete set null,
  account_id uuid references telegram_accounts(id) on delete set null,
  state text not null default 'buying'
    check (state in ('buying', 'purchased', 'code_wait', 'password_wait', 'done', 'failed')),
  error text,
  code_attempts integer not null default 0,
  -- The code already submitted, so the same one is never sent twice.
  last_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lolz_purchases_created_idx on lolz_purchases (created_at desc);

alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'resend_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat',
                  'reconcile_chats', 'fetch_service_messages', 'check_spambot', 'search_chats'));

create index if not exists system_events_account_at_idx on system_events (account_id, at desc) where account_id is not null;
