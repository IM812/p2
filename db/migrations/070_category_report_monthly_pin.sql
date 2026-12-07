-- Monthly reports, and the id of the report message the bot pinned last so the next one replaces it.
alter table category_reports drop constraint if exists category_reports_period_check;
alter table category_reports add constraint category_reports_period_check check (period in ('daily', 'weekly', 'monthly'));
alter table category_reports add column if not exists pinned_message_id bigint;
