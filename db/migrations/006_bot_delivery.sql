-- Notification bot: each category posts to one group (optionally split into forum topics) via the Bot API.
alter table categories add column if not exists bot_chat_id text not null default '';
alter table categories add column if not exists bot_keywords_topic integer;
alter table categories add column if not exists bot_applications_topic integer;
alter table categories add column if not exists bot_replies_topic integer;
alter table categories add column if not exists bot_send_keywords boolean not null default false;
alter table categories add column if not exists bot_send_applications boolean not null default true;
alter table categories add column if not exists bot_send_replies boolean not null default true;

-- First reply to the author: a fixed template or text written by the AI from a per-category prompt.
alter table categories add column if not exists reply_mode text not null default 'template';
alter table categories drop constraint if exists categories_reply_mode_check;
alter table categories add constraint categories_reply_mode_check check (reply_mode in ('template', 'ai'));
alter table categories add column if not exists reply_prompt text not null default '';

-- Conversation with the author after the first reply; mirrored into the "replies" topic.
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null unique references applications(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  kind text not null check (kind in ('private', 'chat')),
  peer_telegram_id text,
  peer_access_hash text,
  last_message_id bigint not null default 0,
  last_polled_at timestamptz,
  active_until timestamptz not null default now() + interval '7 days',
  created_at timestamptz not null default now()
);
create index if not exists conversations_poll_idx on conversations (active_until, last_polled_at) where kind = 'private';
create index if not exists conversations_account_idx on conversations (account_id);

create table if not exists conversation_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  telegram_message_id bigint,
  text text not null,
  created_at timestamptz not null default now(),
  unique (conversation_id, telegram_message_id)
);

-- Outbox now also carries bot posts that are not tied to an application (keyword matches) or repeat per application (dialog).
alter table outgoing_messages alter column application_id drop not null;
alter table outgoing_messages add column if not exists message_id uuid references incoming_messages(id) on delete cascade;
alter table outgoing_messages add column if not exists conversation_message_id uuid references conversation_messages(id) on delete cascade;
-- Generated reply text is stored before sending so a retry never pays for a second AI call or sends a different text.
alter table outgoing_messages add column if not exists body text;
alter table outgoing_messages drop constraint if exists outgoing_messages_kind_check;
alter table outgoing_messages add constraint outgoing_messages_kind_check
  check (kind in ('notify', 'reply', 'bot_keyword', 'bot_application', 'bot_dialog'));
alter table outgoing_messages drop constraint if exists outgoing_messages_application_id_kind_key;
create unique index if not exists outgoing_messages_application_kind_uidx on outgoing_messages (application_id, kind)
  where kind in ('notify', 'reply', 'bot_application');
create unique index if not exists outgoing_messages_keyword_uidx on outgoing_messages (message_id) where kind = 'bot_keyword';
create unique index if not exists outgoing_messages_dialog_uidx on outgoing_messages (conversation_message_id) where kind = 'bot_dialog';
create index if not exists outgoing_messages_message_idx on outgoing_messages (message_id) where message_id is not null;
alter table outgoing_messages drop constraint if exists outgoing_messages_target_check;
alter table outgoing_messages add constraint outgoing_messages_target_check check (
  (kind = 'bot_keyword' and message_id is not null)
  or (kind = 'bot_dialog' and conversation_message_id is not null and application_id is not null)
  or (kind in ('notify', 'reply', 'bot_application') and application_id is not null)
);
