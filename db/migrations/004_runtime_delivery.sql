-- Secrets editable from the panel (Telegram API, AI keys). Values are AES-256-GCM encrypted with SESSION_ENCRYPTION_KEY.
create table if not exists integration_secrets (
  key text primary key,
  value_encrypted text not null,
  updated_at timestamptz not null default now()
);

-- Stateless login: the half-authorized MTProto session survives between serverless invocations / worker restarts.
alter table telegram_accounts add column if not exists auth_session_encrypted text;
alter table telegram_accounts add column if not exists auth_phone_code_hash text;
alter table telegram_accounts add column if not exists auth_started_at timestamptz;

-- Access hashes let a fresh client address chats and users without an entity cache.
alter table telegram_chats add column if not exists access_hash text;
alter table telegram_chats add column if not exists last_message_id bigint;

alter table incoming_messages add column if not exists author_telegram_id text;
alter table incoming_messages add column if not exists author_access_hash text;

-- Category delivery: a bound Telegram group receives applications; the account can answer the author.
alter table categories add column if not exists chat_scope text not null default 'selected';
alter table categories drop constraint if exists categories_chat_scope_check;
alter table categories add constraint categories_chat_scope_check check (chat_scope in ('selected', 'all'));
alter table categories add column if not exists notify_chat_id uuid references telegram_chats(id) on delete set null;
alter table categories add column if not exists reply_enabled boolean not null default false;
alter table categories add column if not exists reply_template text not null default '';
create index if not exists categories_notify_chat_idx on categories (notify_chat_id) where notify_chat_id is not null;

create table if not exists outgoing_messages (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications(id) on delete cascade,
  kind text not null check (kind in ('notify', 'reply')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (application_id, kind)
);
create index if not exists outgoing_messages_queue_idx on outgoing_messages (status, next_attempt_at);

alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat'));
