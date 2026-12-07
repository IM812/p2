-- Per-category switch for message context (replied-to + preceding messages) and how many neighbours to take.
alter table categories
  add column if not exists use_message_context boolean not null default true,
  add column if not exists context_size integer not null default 4 check (context_size between 1 and 10);
