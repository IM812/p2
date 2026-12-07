-- Просмотры постов в собственных каналах нейрокомментеров: по замерам считаются «всего», «+за сутки» и «+за неделю».
-- Прежняя таблица (просмотры постов, под которыми комментировали) больше не нужна.
drop table if exists neurocomment_post_views;

create table if not exists neurocomment_own_views (
  id bigserial primary key,
  account_id uuid not null references telegram_accounts(id) on delete cascade,
  channel_tg_id text not null,
  channel_username text,
  post_id bigint not null,
  views integer not null,
  taken_at timestamptz not null default now()
);

create index if not exists neurocomment_own_views_account_idx on neurocomment_own_views (account_id, taken_at desc);
create index if not exists neurocomment_own_views_taken_idx on neurocomment_own_views (taken_at);
