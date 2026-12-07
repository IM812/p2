-- Chats joined through the catalog stayed `pending` without a category unless the catalog entry had its own
-- category_id. Use the category link or the account's work category too, and start monitoring them.
update telegram_chats tc
set category_id = src.category_id, status = 'active', updated_at = now()
from (
  select distinct on (a.chat_id) a.chat_id, coalesce(cc.category_id, ccc.category_id, ta.work_category_id) as category_id
  from catalog_assignments a
  join catalog_chats cc on cc.id = a.catalog_chat_id
  join telegram_accounts ta on ta.id = a.account_id
  left join category_catalog_chats ccc on ccc.catalog_chat_id = cc.id
  where a.state = 'joined' and a.chat_id is not null
  order by a.chat_id, ccc.category_id
) src
where tc.id = src.chat_id
  and src.category_id is not null
  and tc.category_id is null
  and tc.status in ('pending', 'stopped');
