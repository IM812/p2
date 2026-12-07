-- One role per account, chosen from a list instead of per-category switches.
alter table telegram_accounts add column if not exists role text not null default 'parser';

do $$ begin
  alter table telegram_accounts add constraint telegram_accounts_role_check
    check (role in ('parser', 'sender', 'spammer', 'inviter', 'neurocommenter'));
exception when duplicate_object then null;
end $$;

-- Carry over what accounts already do in categories, so nobody loses their current role.
update telegram_accounts a set role = case
    when exists (select 1 from categories ic where jsonb_typeof(ic.invite_settings->'accountIds') = 'array' and ic.invite_settings->'accountIds' ? a.id::text) then 'inviter'
    when exists (select 1 from category_accounts ca where ca.account_id = a.id and ca.role = 'sender') then 'sender'
    when exists (select 1 from category_accounts ca where ca.account_id = a.id and ca.role = 'spammer') then 'spammer'
    when exists (select 1 from neurocomment_accounts na where na.account_id = a.id) then 'neurocommenter'
    else 'parser'
  end
where a.role = 'parser';

create index if not exists telegram_accounts_role_idx on telegram_accounts (role);
