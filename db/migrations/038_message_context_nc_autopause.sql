-- Message context: what the message replies to (captured at ingest) and a frozen snapshot of the neighbouring
-- messages taken when the pipeline first evaluates it. Both feed the AI and the manager's lead card.
alter table incoming_messages
  add column if not exists reply_to_message_id bigint,
  add column if not exists reply_to_text text,
  add column if not exists reply_to_author text,
  add column if not exists thread jsonb;

-- Neurocommenting auto-pause: a ban or a deleted comment pauses the channel and moves it to a separate list.
alter table neurocomment_channels
  add column if not exists paused_at timestamptz,
  add column if not exists pause_reason text,
  -- Deletions before the operator resumed the channel no longer count towards the next pause.
  add column if not exists resumed_at timestamptz,
  add column if not exists discussion_id text;

alter table neurocomment_memberships
  add column if not exists discussion_access_hash text,
  add column if not exists banned_at timestamptz,
  add column if not exists ban_reason text;

alter table neurocomment_comments
  add column if not exists deleted_at timestamptz,
  add column if not exists alive_checked_at timestamptz;

create index if not exists neurocomment_comments_alive_idx on neurocomment_comments (sent_at) where status = 'sent' and deleted_at is null;

alter table neurocomment_settings
  add column if not exists auto_pause boolean not null default true,
  add column if not exists pause_after_deletions integer not null default 1 check (pause_after_deletions between 1 and 20),
  add column if not exists daily_limit_per_channel integer not null default 3 check (daily_limit_per_channel between 0 and 100);
