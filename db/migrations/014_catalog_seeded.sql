-- Chats an account already had when it was connected belong in the catalog; only later additions count as "extra".
alter table telegram_accounts add column if not exists catalog_seeded_at timestamptz;
