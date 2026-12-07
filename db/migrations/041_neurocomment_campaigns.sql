-- Neurocommenting projects: each one has its own settings, accounts and channels, so several products can be promoted
-- at once. A project may belong to a category (configured from the category page) or stand alone.
create table if not exists neurocomment_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category_id uuid unique references categories(id) on delete set null,
  enabled boolean not null default false,
  mode text not null default 'moderation' check (mode in ('moderation', 'auto')),
  profile jsonb not null default '{}'::jsonb,
  prompt text not null default '',
  model text not null default '',
  min_relevance integer not null default 60 check (min_relevance between 0 and 100),
  min_quality integer not null default 70 check (min_quality between 0 and 100),
  variants_count integer not null default 3 check (variants_count between 1 and 5),
  max_regenerations integer not null default 2 check (max_regenerations between 0 and 5),
  analyze_discussion boolean not null default true,
  min_delay_seconds integer not null default 120 check (min_delay_seconds >= 0),
  max_delay_seconds integer not null default 900 check (max_delay_seconds >= 0),
  daily_limit_per_account integer not null default 20 check (daily_limit_per_account > 0),
  daily_limit_per_channel integer not null default 3 check (daily_limit_per_channel between 0 and 100),
  auto_pause boolean not null default true,
  pause_after_deletions integer not null default 1 check (pause_after_deletions between 1 and 20),
  min_post_length integer not null default 40 check (min_post_length >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The single settings row becomes the first project, but only when something was configured in it.
insert into neurocomment_campaigns (
  id, name, enabled, mode, profile, prompt, model, min_relevance, min_quality, variants_count, max_regenerations,
  analyze_discussion, min_delay_seconds, max_delay_seconds, daily_limit_per_account, daily_limit_per_channel,
  auto_pause, pause_after_deletions, min_post_length)
select '00000000-0000-4000-8000-000000000001', 'Основной проект', s.enabled, s.mode, s.profile, s.prompt, s.model,
  s.min_relevance, s.min_quality, s.variants_count, s.max_regenerations, s.analyze_discussion, s.min_delay_seconds,
  s.max_delay_seconds, s.daily_limit_per_account, s.daily_limit_per_channel, s.auto_pause, s.pause_after_deletions,
  s.min_post_length
from neurocomment_settings s
where s.id = 1
  and (s.enabled or exists (select 1 from neurocomment_channels) or exists (select 1 from neurocomment_accounts))
on conflict (id) do nothing;

alter table neurocomment_channels add column if not exists campaign_id uuid references neurocomment_campaigns(id) on delete cascade;
update neurocomment_channels set campaign_id = '00000000-0000-4000-8000-000000000001' where campaign_id is null;
alter table neurocomment_channels alter column campaign_id set not null;
-- The same channel may be watched by two projects with different topics.
alter table neurocomment_channels drop constraint if exists neurocomment_channels_link_key;
create unique index if not exists neurocomment_channels_campaign_link_key on neurocomment_channels (campaign_id, link);

alter table neurocomment_accounts add column if not exists campaign_id uuid references neurocomment_campaigns(id) on delete cascade;
update neurocomment_accounts set campaign_id = '00000000-0000-4000-8000-000000000001' where campaign_id is null;
alter table neurocomment_accounts alter column campaign_id set not null;
alter table neurocomment_accounts drop constraint if exists neurocomment_accounts_pkey;
alter table neurocomment_accounts add primary key (campaign_id, account_id);
create index if not exists neurocomment_accounts_account_idx on neurocomment_accounts (account_id);

alter table neurocomment_events add column if not exists campaign_id uuid references neurocomment_campaigns(id) on delete cascade;
update neurocomment_events e set campaign_id = ch.campaign_id
from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
where e.comment_id = c.id and e.campaign_id is null;
update neurocomment_events set campaign_id = '00000000-0000-4000-8000-000000000001'
where campaign_id is null and exists (select 1 from neurocomment_campaigns where id = '00000000-0000-4000-8000-000000000001');
create index if not exists neurocomment_events_campaign_idx on neurocomment_events (campaign_id, created_at desc);
