-- Each parser account can log in with its own Telegram application (my.telegram.org). Empty = shared panel/env values.
alter table telegram_accounts add column if not exists api_id integer;
alter table telegram_accounts add column if not exists api_hash_encrypted text;
