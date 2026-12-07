alter table worker_commands drop constraint if exists worker_commands_type_check;
alter table worker_commands add constraint worker_commands_type_check
  check (type in ('send_code', 'resend_code', 'sign_in', 'check_password', 'sync_chats', 'reload', 'logout', 'join_chat', 'leave_chat',
                  'reconcile_chats', 'fetch_service_messages', 'check_spambot', 'search_chats', 'leave_all'));
