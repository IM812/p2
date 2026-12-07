-- Authors the parser must never turn into applications (kind = 'block'), or that bypass the per-author limit (kind = 'exempt').
-- category_id null = every category. An entry matches by Telegram id or by @username (stored lowercased, without @).
create table if not exists blocked_authors (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'block' check (kind in ('block', 'exempt')),
  telegram_id text,
  username text,
  name text not null default '',
  category_id uuid references categories(id) on delete cascade,
  reason text not null default '',
  hits integer not null default 0,
  last_hit_at timestamptz,
  created_at timestamptz not null default now(),
  check (telegram_id is not null or username is not null)
);
create unique index if not exists blocked_authors_uidx on blocked_authors
  (kind, coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(telegram_id, ''), coalesce(username, ''));
create index if not exists blocked_authors_telegram_idx on blocked_authors (telegram_id) where telegram_id is not null;
create index if not exists blocked_authors_username_idx on blocked_authors (username) where username is not null;
create index if not exists incoming_messages_author_idx on incoming_messages (author_telegram_id, category_id) where author_telegram_id is not null;

-- Stop words applied to every category that has use_global_stop_words on.
create table if not exists global_stop_words (
  value text primary key,
  match_mode text not null default 'word' check (match_mode in ('word', 'substring')),
  created_at timestamptz not null default now()
);

alter table categories add column if not exists max_per_author_per_day integer not null default 0;
alter table categories add column if not exists use_global_stop_words boolean not null default true;
-- {"enabled":false,"days":[1..7],"from":"09:00","to":"21:00","outside":"defer"|"skip"}
alter table categories add column if not exists schedule jsonb not null default '{"enabled":false}'::jsonb;
-- Multi-step private dialog settings, see CategoryDialog.
alter table categories add column if not exists dialog jsonb not null default '{"enabled":false}'::jsonb;

-- Who drives the dialog now: the AI (auto), a human after handoff, or nobody (stopped / done).
alter table conversations add column if not exists mode text not null default 'auto'
  check (mode in ('auto', 'handoff', 'stopped', 'done'));
alter table conversations add column if not exists intent text not null default 'none'
  check (intent in ('none', 'interested', 'buying', 'refused'));
alter table conversations add column if not exists ai_turns integer not null default 0;
alter table conversations add column if not exists mode_reason text;
alter table conversations add column if not exists mode_changed_at timestamptz;

-- dialog_reply: the next AI message in a private dialog; dialog_event: a bot note about handoff / stop.
alter table outgoing_messages drop constraint if exists outgoing_messages_kind_check;
alter table outgoing_messages add constraint outgoing_messages_kind_check
  check (kind in ('notify', 'reply', 'bot_keyword', 'bot_application', 'bot_dialog', 'bot_reaction', 'bot_edit', 'dialog_reply', 'bot_dialog_event'));
create unique index if not exists outgoing_messages_dialog_reply_uidx on outgoing_messages (conversation_message_id) where kind = 'dialog_reply';
create unique index if not exists outgoing_messages_dialog_event_uidx on outgoing_messages (conversation_message_id) where kind = 'bot_dialog_event';

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging'));
