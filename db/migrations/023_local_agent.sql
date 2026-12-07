-- Requests to my.telegram.org relayed through the user's local agent (home IP), plus its heartbeat.
create table if not exists local_agent_requests (
  id uuid primary key default gen_random_uuid(),
  method text not null,
  path text not null,
  headers text not null,
  body text,
  status int,
  set_cookies text[],
  response_body text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  done_at timestamptz
);

create index if not exists local_agent_requests_pending on local_agent_requests (created_at) where claimed_at is null;

create table if not exists local_agent_heartbeat (
  id int primary key default 1 check (id = 1),
  last_seen_at timestamptz not null,
  info text
);
