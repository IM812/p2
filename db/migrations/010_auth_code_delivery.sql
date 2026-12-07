-- Where Telegram actually delivered the login code, so the panel can say "check SMS / email / the Telegram app"
-- and resend through the next channel (auth.resendCode) instead of restarting the login.
alter table telegram_accounts
  add column if not exists auth_code_type text,
  add column if not exists auth_code_next_type text,
  add column if not exists auth_code_length integer,
  add column if not exists auth_code_hint text,
  add column if not exists auth_code_resend_at timestamptz;

alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'resend_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat', 'reconcile_chats'));
