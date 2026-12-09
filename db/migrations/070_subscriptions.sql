-- Subscription management: saved targets, a persistent job queue, per-account results, current membership state,
-- cooldowns and an immutable action log. Purely additive: no existing table is changed.
-- All state lives here so it survives a server restart. FloodWait is only ever stored as a cooldown to wait out.

create table if not exists sub_targets (
  id uuid primary key default gen_random_uuid(),
  url text not null,
  username text,
  tg_id bigint,
  title text not null default '',
  kind text not null default 'channel' check (kind in ('channel','group')),
  is_public boolean not null default true,
  note text not null default '',
  created_by text,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
-- One live target per public username (case-insensitive); archived ones may be re-added.
create unique index if not exists sub_targets_username_live_uidx
  on sub_targets (lower(username)) where username is not null and archived_at is null;

create table if not exists sub_jobs (
  id uuid primary key default gen_random_uuid(),
  target_id uuid not null references sub_targets(id) on delete cascade,
  action text not null check (action in ('check','join','leave')),
  scope text not null check (scope in ('category','accounts')),
  category_id uuid references categories(id) on delete set null,
  account_ids uuid[] not null default '{}',
  limit_count integer not null default 5 check (limit_count between 1 and 50),
  status text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  rerun_of uuid references sub_jobs(id) on delete set null,
  created_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  summary jsonb not null default '{}'::jsonb
);
create index if not exists sub_jobs_target_idx on sub_jobs (target_id, created_at desc);
create index if not exists sub_jobs_status_idx on sub_jobs (status, created_at);

-- One row per account per job: the basis of the per-account report.
create table if not exists sub_job_items (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references sub_jobs(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued','running','done','failed','skipped','cancelled')),
  result_code text,
  error text,
  flood_wait_s integer,
  attempts integer not null default 0,
  scheduled_at timestamptz not null default now(),
  started_at timestamptz,
  done_at timestamptz,
  unique (job_id, account_id)
);
create index if not exists sub_job_items_queue_idx on sub_job_items (status, scheduled_at);
create index if not exists sub_job_items_account_idx on sub_job_items (account_id, done_at desc);

-- Latest known membership of an account in a target; checked_at tells how fresh it is.
create table if not exists sub_account_state (
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  target_id uuid not null references sub_targets(id) on delete cascade,
  state text not null default 'unknown' check (state in ('member','not_member','banned','unknown')),
  checked_at timestamptz not null default now(),
  source_item_id uuid references sub_job_items(id) on delete set null,
  primary key (account_id, target_id)
);
create index if not exists sub_account_state_target_idx on sub_account_state (target_id, state);

-- Persistent pause for an account after FloodWait; the queue skips the account until `until`.
create table if not exists sub_account_cooldown (
  account_id uuid primary key references telegram_accounts(id) on delete cascade,
  until timestamptz not null,
  reason text not null default '',
  updated_at timestamptz not null default now()
);

-- Append-only action history, queryable per account, per job and per target.
create table if not exists sub_events (
  id bigserial primary key,
  ts timestamptz not null default now(),
  actor text,
  job_id uuid references sub_jobs(id) on delete set null,
  target_id uuid references sub_targets(id) on delete set null,
  account_id uuid references telegram_accounts(id) on delete set null,
  type text not null,
  payload jsonb not null default '{}'::jsonb
);
create index if not exists sub_events_job_idx on sub_events (job_id, ts);
create index if not exists sub_events_account_idx on sub_events (account_id, ts desc);
create index if not exists sub_events_target_idx on sub_events (target_id, ts desc);
