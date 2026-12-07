-- Chat catalog: the desired state — which chats exist and which accounts must be members.
-- The worker periodically compares it with each account's real dialog list.
create table if not exists catalog_chats (
  id uuid primary key default gen_random_uuid(),
  link text not null,
  -- 'u:<username>' | 'i:<invite hash>' | 'id:<telegram id>' — one catalog row per real chat link.
  link_key text not null unique,
  username text,
  invite_hash text,
  telegram_id text,
  title text,
  category_id uuid references categories(id) on delete set null,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists catalog_chats_telegram_idx on catalog_chats (telegram_id) where telegram_id is not null;
create index if not exists catalog_chats_username_idx on catalog_chats (lower(username)) where username is not null;
create index if not exists catalog_chats_category_idx on catalog_chats (category_id) where category_id is not null;

create table if not exists catalog_assignments (
  catalog_chat_id uuid not null references catalog_chats(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  -- pending: must join · joined: confirmed member · kicked: was a member, now absent · failed: join impossible
  state text not null default 'pending' check (state in ('pending', 'joined', 'kicked', 'failed')),
  chat_id uuid references telegram_chats(id) on delete set null,
  last_error text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  joined_at timestamptz,
  left_at timestamptz,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (catalog_chat_id, account_id)
);
create index if not exists catalog_assignments_account_state_idx on catalog_assignments (account_id, state, next_attempt_at);
create index if not exists catalog_assignments_chat_idx on catalog_assignments (chat_id) where chat_id is not null;

alter table telegram_accounts add column if not exists chats_checked_at timestamptz;
alter table telegram_accounts add column if not exists last_join_at timestamptz;

alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat', 'reconcile_chats'));

update app_settings
set data = jsonb_build_object('chatSyncIntervalMinutes', 30, 'joinIntervalSeconds', 180, 'autoRejoinKicked', false) || data
where id = 1;
