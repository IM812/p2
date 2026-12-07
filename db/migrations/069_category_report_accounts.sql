-- Linking a whole extra neurocomment project to a category pulled every account of that project into the category's
-- reports, including ones that never worked for the client. Reports now take exactly the accounts listed here.
create table if not exists category_report_accounts (
  category_id uuid not null references categories(id) on delete cascade,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (category_id, account_id)
);
create index if not exists category_report_accounts_account_idx on category_report_accounts (account_id);

update neurocomment_campaigns set report_category_id = null where report_category_id is not null;
