-- Every category listens to every chat; only keywords decide what becomes an application.
update categories set chat_scope = 'all' where chat_scope <> 'all';
delete from category_chat_exclusions;
