-- Each bot stream can go to its own group; '' keeps the category's main bot group (bot_chat_id).
alter table categories add column if not exists bot_keywords_chat text not null default '';
alter table categories add column if not exists bot_applications_chat text not null default '';
alter table categories add column if not exists bot_replies_chat text not null default '';
