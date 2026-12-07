-- Every foreign key gets an index on the referencing side. Without one, deleting an account, chat, category or an
-- expired message (housekeeping does this every 10 minutes) scans the whole referencing table under lock.
-- Nullable columns use partial indexes: the FK lookup is always "= $id", so NULL rows never need indexing.

create index if not exists incoming_messages_account_idx on incoming_messages (account_id);

create index if not exists filter_rules_chat_idx on filter_rules (chat_id) where chat_id is not null;

create index if not exists applications_category_idx on applications (category_id) where category_id is not null;
create index if not exists applications_account_idx on applications (account_id) where account_id is not null;

create index if not exists system_events_account_idx on system_events (account_id) where account_id is not null;
create index if not exists system_events_chat_idx on system_events (chat_id) where chat_id is not null;
create index if not exists system_events_category_idx on system_events (category_id) where category_id is not null;
create index if not exists system_events_message_idx on system_events (message_id) where message_id is not null;

create index if not exists worker_commands_account_idx on worker_commands (account_id) where account_id is not null;
create index if not exists worker_commands_created_idx on worker_commands (created_at);
