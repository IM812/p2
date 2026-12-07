-- Whether the delivery group is a supergroup with topics (forum) or a plain group without them.
alter table categories add column if not exists bot_use_topics boolean;
update categories set bot_use_topics = coalesce(bot_keywords_topic, bot_applications_topic, bot_replies_topic) is not null where bot_use_topics is null;
alter table categories alter column bot_use_topics set default false;
alter table categories alter column bot_use_topics set not null;
