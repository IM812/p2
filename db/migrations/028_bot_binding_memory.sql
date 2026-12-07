-- Remember which Telegram bot a category used, by Telegram bot ID. It survives deleting the bot row
-- (bot_id is set null on delete), so re-adding the same bot token restores every category binding.
alter table categories add column if not exists bot_telegram_id text;

update categories c set bot_telegram_id = b.telegram_id from bots b where b.id = c.bot_id and c.bot_telegram_id is null;

create or replace function categories_remember_bot() returns trigger language plpgsql as $$
begin
  if new.bot_id is not null then
    select telegram_id into new.bot_telegram_id from bots where id = new.bot_id;
  end if;
  return new;
end
$$;

drop trigger if exists categories_remember_bot on categories;
create trigger categories_remember_bot before insert or update of bot_id on categories
  for each row execute function categories_remember_bot();
