-- Группа, куда проект нейрокомментинга присылает ленту комментариев. Пусто — группа категории проекта, иначе общая лента.
alter table neurocomment_campaigns add column if not exists feed_chat_id text not null default '';
