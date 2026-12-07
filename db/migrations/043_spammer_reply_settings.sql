-- Separate reply settings per role. Existing columns (reply_mode, reply_template, reply_prompt, reply_model) stay the
-- sender's (DM); the spammer (answers in the chat) gets its own text, model, delay and chat filter.
-- An empty chat list means "every chat". Chat IDs are Telegram IDs of the source chat.
alter table categories add column if not exists reply_delay_seconds integer not null default 0;
alter table categories add column if not exists reply_chat_ids text[] not null default '{}';
alter table categories add column if not exists spammer_reply_mode text not null default 'template';
alter table categories add column if not exists spammer_reply_template text not null default '';
alter table categories add column if not exists spammer_reply_prompt text not null default '';
alter table categories add column if not exists spammer_reply_model text not null default '';
alter table categories add column if not exists spammer_reply_delay_seconds integer not null default 0;
alter table categories add column if not exists spammer_chat_ids text[] not null default '{}';

alter table categories drop constraint if exists categories_spammer_reply_mode_check;
alter table categories add constraint categories_spammer_reply_mode_check check (spammer_reply_mode in ('template', 'ai'));
alter table categories drop constraint if exists categories_reply_delay_check;
alter table categories add constraint categories_reply_delay_check check (reply_delay_seconds between 0 and 86400 and spammer_reply_delay_seconds between 0 and 86400);

-- Until now chat replies used the shared text, so keep them working exactly as before.
update categories
set spammer_reply_mode = reply_mode,
    spammer_reply_template = reply_template,
    spammer_reply_prompt = reply_prompt,
    spammer_reply_model = reply_model
where spammer_reply_template = '' and spammer_reply_prompt = '';
