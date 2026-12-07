-- Per-category report: which bot posts it, where, and how often.
create table if not exists category_reports (
  category_id uuid primary key references categories(id) on delete cascade,
  enabled boolean not null default false,
  bot_id uuid references bots(id) on delete set null,
  chat_id text not null default '',
  topic_id integer,
  period text not null default 'daily' check (period in ('daily', 'weekly')),
  hour smallint not null default 21 check (hour between 0 and 23),
  weekday smallint not null default 1 check (weekday between 1 and 7),
  -- Local date (daily) or ISO week (weekly) of the last scheduled send; claimed before sending.
  last_sent_key text not null default '',
  last_sent_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
create index if not exists category_reports_enabled_idx on category_reports (enabled) where enabled;
