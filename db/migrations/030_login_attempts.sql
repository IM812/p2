-- Failed panel logins. Serverless instances do not share memory, so brute-force throttling must live in the database.
create table if not exists login_attempts (
  id bigserial primary key,
  ip text not null,
  created_at timestamptz not null default now()
);
create index if not exists login_attempts_ip_idx on login_attempts (ip, created_at);
create index if not exists login_attempts_created_idx on login_attempts (created_at);
