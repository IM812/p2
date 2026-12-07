-- Databases migrated with an early revision of 021 lack the worker lock column; claiming jobs fails without it.
alter table neurocomment_comments add column if not exists locked_at timestamptz;
create index if not exists neurocomment_comments_locked_idx on neurocomment_comments (status, locked_at) where locked_at is not null;
