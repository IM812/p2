-- «Парсер» и «Универсальный» — одна и та же роль: аккаунт читает свои чаты и собирает заявки.
update telegram_accounts set role = 'universal' where role = 'parser';

alter table telegram_accounts drop constraint if exists telegram_accounts_role_check;
alter table telegram_accounts add constraint telegram_accounts_role_check
  check (role in ('universal', 'sender', 'spammer', 'inviter', 'neurocommenter'));
