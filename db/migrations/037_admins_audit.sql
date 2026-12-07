-- Panel administrators with their own logins and per-section rights. The owner (ADMIN_LOGIN / ADMIN_PASSWORD) is not stored here.
create table if not exists admin_users (
  id uuid primary key default gen_random_uuid(),
  login text not null,
  name text not null,
  password_hash text not null,
  permissions jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists admin_users_login_idx on admin_users (lower(login));

-- Who did what. admin_id is text so the entry survives deleting the administrator ('owner' for the env account).
create table if not exists admin_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  admin_id text,
  admin_login text not null default '',
  admin_name text not null default '',
  kind text not null default 'change',
  action text not null,
  summary text not null default '',
  details jsonb,
  ok boolean not null default true,
  error text,
  ip text
);
create index if not exists admin_audit_at_idx on admin_audit (at desc);
create index if not exists admin_audit_admin_idx on admin_audit (admin_id, at desc);

-- Personal interface preferences (e.g. hidden launch checklist), keyed by admin id or 'owner'.
create table if not exists admin_prefs (
  admin_key text primary key,
  data jsonb not null default '{}'::jsonb
);
