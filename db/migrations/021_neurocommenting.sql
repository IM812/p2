-- Neurocommenting: chosen accounts leave AI-written comments under new posts of chosen channels.
create table if not exists neurocomment_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default false,
  prompt text not null default '',
  model text not null default '',
  min_delay_seconds integer not null default 120 check (min_delay_seconds >= 0),
  max_delay_seconds integer not null default 900 check (max_delay_seconds >= 0),
  daily_limit_per_account integer not null default 20 check (daily_limit_per_account > 0),
  min_post_length integer not null default 40 check (min_post_length >= 0),
  updated_at timestamptz not null default now()
);
insert into neurocomment_settings (id) values (1) on conflict (id) do nothing;

create table if not exists neurocomment_accounts (
  account_id uuid primary key references telegram_accounts(id) on delete cascade,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists neurocomment_channels (
  id uuid primary key default gen_random_uuid(),
  link text not null unique,
  title text not null default '',
  username text,
  telegram_id text,
  last_post_id bigint,
  enabled boolean not null default true,
  last_error text,
  checked_at timestamptz,
  created_at timestamptz not null default now()
);

-- Access hashes are per account, so every commenter resolves and joins the channel on its own.
create table if not exists neurocomment_memberships (
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  channel_id uuid not null references neurocomment_channels(id) on delete cascade,
  access_hash text not null,
  joined_at timestamptz not null default now(),
  primary key (account_id, channel_id)
);
create index if not exists neurocomment_memberships_channel_idx on neurocomment_memberships (channel_id);

create table if not exists neurocomment_comments (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references neurocomment_channels(id) on delete cascade,
  post_id bigint not null,
  post_text text not null,
  post_at timestamptz,
  account_id uuid references telegram_accounts(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  comment_text text,
  error text,
  attempts integer not null default 0,
  scheduled_at timestamptz not null default now(),
  locked_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (channel_id, post_id)
);
create index if not exists neurocomment_comments_due_idx on neurocomment_comments (status, scheduled_at);
create index if not exists neurocomment_comments_account_idx on neurocomment_comments (account_id, sent_at);
create index if not exists neurocomment_comments_created_idx on neurocomment_comments (created_at desc);

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in ('qualification', 'routing', 'reply', 'test', 'neurocomment'));
