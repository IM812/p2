-- Shared chat pool: every chat feeds every category that listens to "all chats".
-- A Telegram message is stored once per interested category, so filters, AI, applications
-- and reactions stay per-category without changing the rest of the pipeline.

do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'incoming_messages'::regclass and contype = 'u'
      and pg_get_constraintdef(oid) = 'UNIQUE (chat_id, telegram_message_id)'
  loop
    execute format('alter table incoming_messages drop constraint %I', c);
  end loop;
end $$;

create unique index if not exists incoming_messages_chat_msg_category_key
  on incoming_messages (chat_id, telegram_message_id, category_id) nulls not distinct;

alter table categories alter column chat_scope set default 'all';
update categories set chat_scope = 'all' where chat_scope <> 'all';
