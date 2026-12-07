-- Очередь переноса аккаунтов по готовым сессиям: воркер забирает по одному с паузой и сразу кладёт на наименее загруженную ноду.
create table if not exists account_import_queue (
  id uuid primary key default gen_random_uuid(),
  source text not null default '',
  display_name text not null,
  username text,
  phone text,
  telegram_user_id text,
  note text not null default '',
  api_id text,
  api_hash_encrypted text,
  session_encrypted text not null,
  -- «Восстановленная» сессия из таблицы: пробуем, если основная отозвана.
  alt_session_encrypted text,
  status text not null default 'pending' check (status in ('pending', 'importing', 'done', 'failed', 'skipped')),
  account_id uuid references telegram_accounts(id) on delete set null,
  node_id text references worker_nodes(id) on delete set null,
  error text,
  attempts int not null default 0,
  locked_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists account_import_queue_user_uidx on account_import_queue (telegram_user_id) where telegram_user_id is not null;
create index if not exists account_import_queue_status_idx on account_import_queue (status, created_at);

create table if not exists account_import_pacing (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  interval_minutes int not null default 4 check (interval_minutes between 1 and 240),
  next_run_at timestamptz not null default now()
);
insert into account_import_pacing (id) values (1) on conflict do nothing;
