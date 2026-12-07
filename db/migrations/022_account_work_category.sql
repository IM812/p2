-- The category an account works in: a label shown next to its name ("Мониторинг 3 (Аренда)")
-- and used to pre-select accounts when chats of that category are added to the catalog.
alter table telegram_accounts
  add column if not exists work_category_id uuid references categories(id) on delete set null;

create index if not exists telegram_accounts_work_category_idx on telegram_accounts (work_category_id);
create index if not exists catalog_assignments_account_state_idx on catalog_assignments (account_id, state, next_attempt_at);

-- One join per account every 5 minutes keeps accounts clear of Telegram join limits.
-- Only the untouched old default is raised; a pace set by an admin stays as is.
update app_settings
set data = jsonb_set(data, '{joinIntervalSeconds}', '300'::jsonb)
where id = 1 and (data->>'joinIntervalSeconds') = '180';
