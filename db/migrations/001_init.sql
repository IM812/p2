-- Telegram parser: initial schema. Applied by `pnpm db:migrate`.

create table if not exists app_settings (
  id smallint primary key default 1 check (id = 1),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

insert into app_settings (id, data) values (1, '{
  "workspaceName": "Основное пространство",
  "timezone": "Europe/Moscow",
  "processingConcurrency": 4,
  "telegramRequestDelayMs": 350,
  "aiProvider": "vercel-ai-gateway",
  "defaultModel": "google/gemini-3.5-flash",
  "aiTimeoutSeconds": 30,
  "messageRetentionDays": 90,
  "eventRetentionDays": 30,
  "notifyOnAccountError": true,
  "notifyOnAiError": true,
  "notifyDailySummary": false,
  "sessionTimeoutMinutes": 60
}'::jsonb) on conflict (id) do nothing;

create table if not exists telegram_accounts (
  id uuid primary key default gen_random_uuid(),
  display_name text not null,
  -- Full phone is required by MTProto sign-in; never returned by the API.
  phone text not null unique,
  phone_masked text not null,
  telegram_id text,
  username text,
  status text not null default 'connecting' check (status in
    ('active','connecting','code_required','password_required','disconnected','auth_required','error','paused')),
  -- AES-256-GCM encrypted GramJS StringSession. Only the worker can decrypt it.
  session_encrypted text,
  messages_processed integer not null default 0,
  last_activity_at timestamptz,
  last_error text,
  comment text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null default '',
  status text not null default 'paused' check (status in ('active','paused')),
  dedupe_window_hours integer not null default 24 check (dedupe_window_hours >= 0),
  max_per_chat_per_day integer not null default 20 check (max_per_chat_per_day >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists category_changes (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  at timestamptz not null default now(),
  author text not null,
  summary text not null
);
create index if not exists category_changes_category_idx on category_changes (category_id, at desc);

create table if not exists telegram_chats (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  -- Marked peer id as returned by GramJS (e.g. -100123… for channels/supergroups).
  telegram_id text not null,
  title text not null,
  type text not null check (type in ('group','supergroup','channel')),
  username text,
  category_id uuid references categories(id) on delete set null,
  status text not null default 'pending' check (status in ('active','stopped','unavailable','access_error','pending')),
  messages_processed integer not null default 0,
  last_message_preview text,
  last_activity_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, telegram_id)
);
create index if not exists telegram_chats_category_idx on telegram_chats (category_id);
create index if not exists telegram_chats_account_status_idx on telegram_chats (account_id, status);

create table if not exists filter_rules (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  chat_id uuid references telegram_chats(id) on delete cascade,
  name text not null,
  type text not null check (type in ('include_any','include_all','exclude_any')),
  match_mode text not null default 'word' check (match_mode in ('word','substring')),
  "values" text[] not null check (cardinality("values") > 0),
  priority integer not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists filter_rules_category_idx on filter_rules (category_id, priority);

create table if not exists prompt_configurations (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  stage text not null check (stage in ('qualification','routing')),
  name text not null,
  model text not null,
  temperature real not null check (temperature between 0 and 1),
  system_prompt text not null,
  min_confidence real not null default 0 check (min_confidence between 0 and 1),
  current_version integer not null default 1,
  unique (category_id, stage)
);

create table if not exists prompt_versions (
  prompt_id uuid not null references prompt_configurations(id) on delete cascade,
  version integer not null,
  saved_at timestamptz not null default now(),
  author text not null,
  note text not null default '',
  system_prompt text not null,
  model text not null,
  temperature real not null,
  primary key (prompt_id, version)
);

create table if not exists incoming_messages (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  chat_id uuid not null references telegram_chats(id) on delete cascade,
  category_id uuid references categories(id) on delete set null,
  telegram_message_id bigint not null,
  text text not null,
  text_hash text not null,
  author_name text not null default '',
  author_username text,
  sent_at timestamptz,
  received_at timestamptz not null default now(),
  -- Idempotency: a reconnect or replay never stores the same Telegram message twice.
  unique (chat_id, telegram_message_id)
);
create index if not exists incoming_messages_received_idx on incoming_messages (received_at desc);
create index if not exists incoming_messages_category_idx on incoming_messages (category_id, received_at desc);
create index if not exists incoming_messages_hash_idx on incoming_messages (category_id, text_hash);

create table if not exists processing_results (
  message_id uuid primary key references incoming_messages(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','processing','done','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  outcome text check (outcome in ('filtered_out','ai1_rejected','application','error')),
  failed_stage text check (failed_stage in ('received','filter','ai1','ai2','application')),
  rejection_reason text,
  filter_passed boolean,
  filter_matches jsonb not null default '[]'::jsonb,
  filtered_at timestamptz,
  ai1 jsonb,
  ai1_at timestamptz,
  ai2 jsonb,
  ai2_at timestamptz,
  error text,
  updated_at timestamptz not null default now()
);
create index if not exists processing_results_queue_idx on processing_results (status, next_attempt_at);

create table if not exists applications (
  id uuid primary key default gen_random_uuid(),
  -- One application per message: re-processing can never create a duplicate.
  message_id uuid not null unique references incoming_messages(id) on delete cascade,
  category_id uuid references categories(id) on delete set null,
  chat_id uuid references telegram_chats(id) on delete set null,
  account_id uuid references telegram_accounts(id) on delete set null,
  destination text not null check (destination in ('private','chat')),
  status text not null default 'new' check (status in ('new','in_progress','done','dismissed')),
  created_at timestamptz not null default now()
);
create index if not exists applications_created_idx on applications (created_at desc);
create index if not exists applications_chat_idx on applications (chat_id, created_at desc);

create table if not exists system_events (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  level text not null check (level in ('info','warning','error')),
  type text not null,
  account_id uuid references telegram_accounts(id) on delete set null,
  chat_id uuid references telegram_chats(id) on delete set null,
  category_id uuid references categories(id) on delete set null,
  message_id uuid references incoming_messages(id) on delete set null,
  summary text not null,
  details jsonb
);
create index if not exists system_events_at_idx on system_events (at desc);
create index if not exists system_events_level_idx on system_events (level, at desc);

-- Commands from the admin panel to the long-running Telegram worker.
create table if not exists worker_commands (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references telegram_accounts(id) on delete cascade,
  type text not null check (type in ('send_code','sign_in','check_password','sync_chats','reload','logout')),
  -- Holds the login code / 2FA password only until the worker consumes it.
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','running','done','failed')),
  error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists worker_commands_queue_idx on worker_commands (status, created_at);

create table if not exists worker_heartbeats (
  worker_id text primary key,
  started_at timestamptz not null,
  last_seen_at timestamptz not null,
  info jsonb not null default '{}'::jsonb
);
