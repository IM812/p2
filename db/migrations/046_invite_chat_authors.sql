-- Invites can come straight from chat messages ("everyone who writes in these chats is a client"), not only from applications.
alter table invite_tasks alter column application_id drop not null;
alter table invite_tasks add column if not exists message_id uuid references incoming_messages(id) on delete cascade;
-- Telegram user id, or the lowercased @username when the id is unknown: one invite per person per target and category.
alter table invite_tasks add column if not exists author_key text;
alter table invite_tasks add column if not exists source text not null default 'lead';
create unique index if not exists invite_tasks_author_uidx on invite_tasks (category_id, target, author_key) where author_key is not null;
