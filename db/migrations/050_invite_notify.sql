-- Every successful invite is posted to the category's report group: which account invited whom and into which chat.
alter table category_reports add column if not exists invite_notify boolean not null default true;
