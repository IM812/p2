-- Замеры просмотров постов, под которыми оставлены комментарии: по ним считаются «всего» и «+за сутки».
create table if not exists neurocomment_post_views (
  id bigserial primary key,
  channel_id uuid not null references neurocomment_channels(id) on delete cascade,
  post_id bigint not null,
  views integer not null,
  taken_at timestamptz not null default now()
);

create index if not exists neurocomment_post_views_post_idx on neurocomment_post_views (channel_id, post_id, taken_at desc);
create index if not exists neurocomment_post_views_taken_idx on neurocomment_post_views (taken_at);
