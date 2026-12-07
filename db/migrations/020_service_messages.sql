-- Messages from the official Telegram account (777000): login codes and new-login alerts, shown on the account page.
-- Kept for 3 days only; codes expire within minutes anyway.
create table if not exists account_service_messages (
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  telegram_message_id bigint not null,
  text text not null,
  code text,
  sent_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (account_id, telegram_message_id)
);
create index if not exists account_service_messages_sent_idx on account_service_messages (account_id, sent_at desc);

alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'resend_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat', 'reconcile_chats', 'fetch_service_messages'));
