-- The group a bot post actually went to. 👍/👎 are matched against it, so a later change of the category's
-- groups (or a bot re-add) never orphans reactions on posts that are already out.
alter table outgoing_messages add column if not exists bot_chat text;
create index if not exists outgoing_messages_bot_post_idx on outgoing_messages (bot_message_id, bot_chat) where bot_message_id is not null;
