-- Where the category answers leads: auto — AI № 2 decides, private — senders always DM, chat — spammers always reply in the chat.
alter table categories add column if not exists reply_route text not null default 'auto';
alter table categories drop constraint if exists categories_reply_route_check;
alter table categories add constraint categories_reply_route_check check (reply_route in ('auto', 'private', 'chat'));
