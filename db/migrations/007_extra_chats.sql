-- When the account (re)appeared in the chat. Used to tell chats someone just added the account to
-- from chats it has been in for a long time.
alter table telegram_chats add column if not exists member_since timestamptz;
update telegram_chats set member_since = created_at where member_since is null;
alter table telegram_chats alter column member_since set default now();
alter table telegram_chats alter column member_since set not null;

create index if not exists telegram_chats_account_member_since_idx on telegram_chats (account_id, member_since) where status <> 'unavailable';
