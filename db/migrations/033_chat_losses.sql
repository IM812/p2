-- One row per chat an account stopped being a member of (kicked, banned, chat deleted), written by the dialog sync.
create table if not exists chat_losses (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  chat_id uuid references telegram_chats(id) on delete set null,
  title text not null default '',
  lost_at timestamptz not null default now(),
  source text not null default 'sync'
);
create index if not exists chat_losses_lost_at_idx on chat_losses (lost_at desc);
create index if not exists chat_losses_account_idx on chat_losses (account_id, lost_at desc);
create index if not exists chat_losses_chat_idx on chat_losses (chat_id) where chat_id is not null;

-- History from before this table existed: catalog kicks were already logged as events.
insert into chat_losses (account_id, chat_id, title, lost_at, source)
select e.account_id, null, coalesce(substring(e.summary from '«(.*)»'), ''), e.at, 'backfill'
from system_events e
where e.type = 'chat_left' and e.account_id is not null and e.summary like 'Аккаунт исключён из%'
  and e.at >= now() - interval '14 days'
  and not exists (select 1 from chat_losses where source = 'backfill');
