-- Reply control per category: check prompts for generated texts, fallback models, a 24h reply limit, extra stop words
-- and the spammer -> sender redirect. Stored as one JSON document like `dialog`; defaults keep current behaviour.
alter table categories add column if not exists reply_rules jsonb not null default '{}'::jsonb;

-- spam_redirect: the author answered the spammer in a chat; the spammer posts a short handoff line and a sender opens the DM.
alter table outgoing_messages drop constraint if exists outgoing_messages_kind_check;
alter table outgoing_messages add constraint outgoing_messages_kind_check
  check (kind in ('notify', 'reply', 'bot_keyword', 'bot_application', 'bot_dialog', 'bot_reaction', 'bot_edit', 'dialog_reply', 'bot_dialog_event', 'spam_redirect'));
create unique index if not exists outgoing_messages_spam_redirect_uidx on outgoing_messages (conversation_message_id) where kind = 'spam_redirect';

-- Chat conversations are polled for replies to the spammer's message.
alter table conversations add column if not exists chat_reply_to bigint;
-- Chat conversations were never polled, so last_message_id is still the spammer's own message.
update conversations set chat_reply_to = last_message_id where kind = 'chat' and chat_reply_to is null and last_message_id > 0;

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging',
  'report_agent', 'reply_check'));
