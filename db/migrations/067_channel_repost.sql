-- Auto-repost: new posts of a source channel are forwarded into the own channels of chosen accounts.
create table if not exists repost_sources (
  id uuid primary key default gen_random_uuid(),
  username text not null,
  title text not null default '',
  enabled boolean not null default true,
  -- true: a copy without the "Forwarded from" header
  drop_author boolean not null default false,
  -- each account reposts at its own random moment within this window after the post appears
  spread_minutes integer not null default 30 check (spread_minutes between 0 and 720),
  -- title of the account's own channel the posts go to (also used when the panel creates one)
  channel_title text not null default 'Фонд Великое Отечество',
  -- how many of the newest posts are reposted on the very first check
  backfill integer not null default 3 check (backfill between 0 and 20),
  last_post_id bigint,
  checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists repost_sources_username_idx on repost_sources (lower(username));

create table if not exists repost_accounts (
  source_id uuid not null references repost_sources(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  channel_id text,
  channel_access_hash text,
  channel_username text,
  channel_title text,
  create_requested boolean not null default false,
  error text,
  checked_at timestamptz,
  added_at timestamptz not null default now(),
  primary key (source_id, account_id)
);

create table if not exists repost_posts (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references repost_sources(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  -- an album is forwarded as one unit
  post_ids bigint[] not null,
  first_post_id bigint not null,
  preview text,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'done', 'failed', 'cancelled')),
  attempts integer not null default 0,
  scheduled_at timestamptz not null default now(),
  done_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  unique (source_id, account_id, first_post_id)
);
create index if not exists repost_posts_due_idx on repost_posts (status, scheduled_at);
create index if not exists repost_posts_created_idx on repost_posts (created_at desc);
