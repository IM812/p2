-- «Универсальный»: аккаунт, который только состоит в чатах и не привязан ни к одной категории.
alter table telegram_accounts drop constraint if exists telegram_accounts_role_check;
alter table telegram_accounts add constraint telegram_accounts_role_check
  check (role in ('universal', 'parser', 'sender', 'spammer', 'inviter', 'neurocommenter'));

alter table telegram_accounts alter column role set default 'universal';

update telegram_accounts set role = 'universal' where role = 'parser' and work_category_id is null;
