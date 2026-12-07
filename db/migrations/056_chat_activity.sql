-- Общение в чатах: спамеры категории сами участвуют в свежих обсуждениях своих чатов, а не только отвечают лидам.
alter table categories add column if not exists chat_activity jsonb not null default '{}'::jsonb;

create table if not exists chat_activity_posts (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  account_id uuid references telegram_accounts(id) on delete set null,
  chat_telegram_id text not null,
  chat_title text not null default '',
  -- sent — реплика отправлена; skipped — нейросеть не нашла, на что ответить; failed — Telegram не дал написать.
  status text not null check (status in ('sent', 'skipped', 'failed')),
  reply_to_message_id bigint,
  reply_to_text text,
  reply_to_author text,
  text text,
  note text,
  test_mode boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists chat_activity_posts_category_idx on chat_activity_posts (category_id, created_at desc);
create index if not exists chat_activity_posts_account_idx on chat_activity_posts (account_id, created_at desc);
create index if not exists chat_activity_posts_chat_idx on chat_activity_posts (chat_telegram_id, created_at desc);
