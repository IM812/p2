-- Test mode: the chosen sender/spammer does not write to the lead author but posts the would-be reply
-- into a test group it is a member of (Telegram chat ID, -100…).
alter table categories add column if not exists reply_test_mode boolean not null default false;
alter table categories add column if not exists reply_test_chat text not null default '';
