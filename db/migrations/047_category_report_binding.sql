-- A group binds itself to a category: the report bot is added through t.me/<bot>?startgroup=<bind_code>.
alter table category_reports add column if not exists bind_code text;
create unique index if not exists category_reports_bind_code_idx on category_reports (bind_code) where bind_code is not null;

-- Spam blocks, bans and lost sessions of the category's accounts are posted to its report group right away.
alter table category_reports add column if not exists alerts_enabled boolean not null default true;
