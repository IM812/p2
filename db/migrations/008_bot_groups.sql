-- Groups and forum topics the delivery bot has seen, so categories can pick them from a list instead of typing IDs.
create table if not exists bot_chats (
  chat_id text primary key,
  title text not null,
  type text not null,
  is_forum boolean not null default false,
  -- member / administrator / left / kicked — from my_chat_member updates.
  bot_status text not null default 'member',
  can_post boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists bot_topics (
  chat_id text not null references bot_chats(chat_id) on delete cascade,
  topic_id integer not null,
  name text,
  updated_at timestamptz not null default now(),
  primary key (chat_id, topic_id)
);

create table if not exists bot_state (
  id smallint primary key default 1 check (id = 1),
  update_offset bigint not null default 0,
  token_fingerprint text,
  polled_at timestamptz
);
insert into bot_state (id) values (1) on conflict do nothing;
