-- The bot marks its keyword post with 👍/👎 once AI decides; that needs the Bot API message id of the post.
alter table outgoing_messages add column if not exists bot_message_id bigint;

alter table outgoing_messages drop constraint if exists outgoing_messages_kind_check;
alter table outgoing_messages add constraint outgoing_messages_kind_check
  check (kind in ('notify', 'reply', 'bot_keyword', 'bot_application', 'bot_dialog', 'bot_reaction'));

alter table outgoing_messages drop constraint if exists outgoing_messages_target_check;
alter table outgoing_messages add constraint outgoing_messages_target_check check (
  (kind in ('bot_keyword', 'bot_reaction') and message_id is not null)
  or (kind = 'bot_dialog' and conversation_message_id is not null and application_id is not null)
  or (kind in ('notify', 'reply', 'bot_application') and application_id is not null)
);

create unique index if not exists outgoing_messages_reaction_uidx on outgoing_messages (message_id) where kind = 'bot_reaction';
