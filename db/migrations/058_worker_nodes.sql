-- Ноды: дополнительные серверы со своими IP. Нода держит живые подключения закреплённых за ней аккаунтов,
-- а основной воркер действует от их имени через SOCKS5-релей ноды — Telegram всегда видит один и тот же IP.
create table if not exists worker_nodes (
  -- Совпадает с NODE_ID в .env ноды и с worker_id её heartbeat.
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title text not null default '',
  public_ip text,
  socks_port int check (socks_port between 1 and 65535),
  socks_password_encrypted text,
  -- Сколько аккаунтов распределение по нодам кладёт на эту ноду, не больше.
  max_accounts int not null default 150 check (max_accounts between 0 and 5000),
  -- Heartbeat агента ноды. Отдельно от worker_heartbeats: те читают serverless-тик и защита от второго основного воркера.
  started_at timestamptz,
  last_seen_at timestamptz,
  info jsonb not null default '{}'::jsonb,
  registered_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table telegram_accounts add column if not exists node_id text references worker_nodes(id) on delete restrict;
-- Когда аккаунт сменил ноду. Новая нода ждёт, пока прежняя отключит его, чтобы сессия не работала с двух IP сразу.
alter table telegram_accounts add column if not exists node_assigned_at timestamptz;
create index if not exists telegram_accounts_node_idx on telegram_accounts (node_id);
