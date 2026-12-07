-- Chats with captcha/antispam bots kick a newcomer minutes after joining; without a counter the account rejoined every
-- sync (~45 min), burning join limits and inviting a spam block. Kicks are counted to back off and finally give up.
alter table catalog_assignments add column if not exists kicks int not null default 0;
alter table catalog_assignments add column if not exists last_kick_at timestamptz;
