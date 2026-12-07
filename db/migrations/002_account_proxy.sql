-- Per-account Telegram proxy (MTProxy or SOCKS link). NULL means "use TELEGRAM_PROXY from the worker env, or connect directly".
-- Contains the proxy secret/credentials: never returned to the browser, only a masked description is.
alter table telegram_accounts add column if not exists proxy_url text;
