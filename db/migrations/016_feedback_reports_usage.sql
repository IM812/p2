-- Operator verdicts (👍/👎 on the bot's posts) override AI. They survive message retention so the examples stay useful.
create table if not exists ai_feedback (
  id uuid primary key default gen_random_uuid(),
  message_id uuid unique references incoming_messages(id) on delete set null,
  category_id uuid references categories(id) on delete cascade,
  chat_title text not null default '',
  text_hash text not null,
  text text not null,
  human_relevant boolean not null,
  ai_relevant boolean,
  ai_reason text,
  reacted_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_feedback_category_idx on ai_feedback (category_id, created_at desc);
create index if not exists ai_feedback_hash_idx on ai_feedback (category_id, text_hash);

-- Every AI call, and every verdict reused instead of a call, for the spend panel.
create table if not exists ai_calls (
  id bigserial primary key,
  at timestamptz not null default now(),
  stage text not null check (stage in ('qualification', 'routing', 'reply', 'test')),
  model text not null default '',
  category_id uuid references categories(id) on delete set null,
  cached boolean not null default false,
  input_tokens integer,
  output_tokens integer
);
create index if not exists ai_calls_at_idx on ai_calls (at);

-- Provider balance over time; spend is the sum of drops between snapshots (top-ups are ignored).
create table if not exists ai_balance_snapshots (
  at timestamptz primary key default now(),
  balance numeric not null,
  currency text not null default ''
);

-- Alerts are sent when a condition appears and once more when it clears, not on every cycle.
create table if not exists alert_state (
  key text primary key,
  active boolean not null default true,
  message text not null default '',
  sent_at timestamptz not null default now()
);

-- The same author posting the same lead in other chats: one application, the extra chats are listed on its card.
create table if not exists application_repeats (
  message_id uuid primary key references incoming_messages(id) on delete cascade,
  application_id uuid not null references applications(id) on delete cascade,
  chat_id uuid references telegram_chats(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists application_repeats_app_idx on application_repeats (application_id, created_at);

alter table outgoing_messages drop constraint if exists outgoing_messages_kind_check;
alter table outgoing_messages add constraint outgoing_messages_kind_check
  check (kind in ('notify', 'reply', 'bot_keyword', 'bot_application', 'bot_dialog', 'bot_reaction', 'bot_edit'));

alter table outgoing_messages drop constraint if exists outgoing_messages_target_check;
alter table outgoing_messages add constraint outgoing_messages_target_check check (
  (kind in ('bot_keyword', 'bot_reaction') and message_id is not null)
  or (kind = 'bot_dialog' and conversation_message_id is not null and application_id is not null)
  or (kind in ('notify', 'reply', 'bot_application', 'bot_edit') and application_id is not null)
);
create unique index if not exists outgoing_messages_edit_uidx on outgoing_messages (application_id) where kind = 'bot_edit';
create index if not exists outgoing_messages_bot_msg_idx on outgoing_messages (bot_message_id) where bot_message_id is not null;
