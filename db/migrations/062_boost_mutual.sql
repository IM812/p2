-- Взаимная раскачка: воркер находит публичные каналы, созданные нашими аккаунтами, и остальные аккаунты понемногу их раскачивают.
alter table boost_campaigns add column if not exists owner_account_id uuid references telegram_accounts(id) on delete set null;
-- true — раскачку создала взаимная подписка, а не оператор.
alter table boost_campaigns add column if not exists auto boolean not null default false;
create index if not exists boost_campaigns_owner_idx on boost_campaigns (owner_account_id) where owner_account_id is not null;

create table if not exists boost_mutual (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,
  -- Сколько наших аккаунтов подписать на каждый наш канал.
  subscribers int not null default 25,
  spread_hours int not null default 72,
  last_topup_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into boost_mutual (id) values (1) on conflict do nothing;

-- Когда у аккаунта последний раз искали его собственные каналы.
create table if not exists boost_owned_scans (
  account_id uuid primary key references telegram_accounts(id) on delete cascade,
  checked_at timestamptz not null default now(),
  channels int not null default 0,
  error text
);
