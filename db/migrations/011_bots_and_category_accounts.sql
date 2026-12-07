-- Several delivery bots; each category picks one. Tokens are AES-256-GCM encrypted with SESSION_ENCRYPTION_KEY.
create table if not exists bots (
  id uuid primary key default gen_random_uuid(),
  token_encrypted text not null,
  telegram_id text unique,
  username text not null default '',
  name text not null default '',
  update_offset bigint not null default 0,
  polled_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

-- Which bot sees which group (bot_chats keeps the shared group/topic metadata).
create table if not exists bot_chat_members (
  bot_id uuid not null references bots(id) on delete cascade,
  chat_id text not null references bot_chats(chat_id) on delete cascade,
  bot_status text not null default 'member',
  can_post boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (bot_id, chat_id)
);
create index if not exists bot_chat_members_chat_idx on bot_chat_members (chat_id);

alter table categories add column if not exists bot_id uuid references bots(id) on delete set null;
create index if not exists categories_bot_idx on categories (bot_id) where bot_id is not null;

-- Accounts that act for a category: sender writes to authors in DMs, spammer replies inside chats.
create table if not exists category_accounts (
  category_id uuid not null references categories(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  role text not null check (role in ('sender', 'spammer')),
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (category_id, account_id, role)
);
create index if not exists category_accounts_account_idx on category_accounts (account_id);

-- The account picked for a reply is kept so retries go out from the same account.
alter table outgoing_messages add column if not exists sender_account_id uuid references telegram_accounts(id) on delete set null;
