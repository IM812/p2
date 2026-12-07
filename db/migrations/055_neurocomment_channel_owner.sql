-- Каждый канал закреплён за одним нейрокомментатором: только он пишет под постами этого канала.
-- Существующие каналы распределяются автоматически при следующей проверке — поровну между аккаунтами проекта.
alter table neurocomment_channels add column if not exists account_id uuid references telegram_accounts(id) on delete set null;

create index if not exists neurocomment_channels_account_idx on neurocomment_channels (account_id);
