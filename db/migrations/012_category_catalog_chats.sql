create table if not exists category_catalog_chats (
  category_id uuid not null references categories(id) on delete cascade,
  catalog_chat_id uuid not null references catalog_chats(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (category_id, catalog_chat_id)
);
create index if not exists category_catalog_chats_chat_idx on category_catalog_chats (catalog_chat_id);

-- Preserve the existing one-category assignments.
insert into category_catalog_chats (category_id, catalog_chat_id)
select cc.category_id, cc.id from catalog_chats cc
where cc.category_id is not null
on conflict do nothing;
