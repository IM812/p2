-- Neurocommenting becomes a pipeline: every new post is analysed for relevance, comments are generated in several
-- variants, checked for quality and either approved by a human (moderation) or by the rules (auto) before publishing.

alter table neurocomment_settings
  add column if not exists mode text not null default 'moderation' check (mode in ('moderation', 'auto')),
  add column if not exists profile jsonb not null default '{}'::jsonb,
  add column if not exists min_relevance integer not null default 60 check (min_relevance between 0 and 100),
  add column if not exists min_quality integer not null default 70 check (min_quality between 0 and 100),
  add column if not exists variants_count integer not null default 3 check (variants_count between 1 and 5),
  add column if not exists max_regenerations integer not null default 2 check (max_regenerations between 0 and 5),
  add column if not exists analyze_discussion boolean not null default true;

alter table neurocomment_comments drop constraint if exists neurocomment_comments_status_check;
update neurocomment_comments set status = case
  when status = 'pending' and comment_text is null then 'found'
  when status = 'pending' then 'approved'
  when status = 'skipped' then 'rejected'
  else status end;
alter table neurocomment_comments alter column status set default 'found';
alter table neurocomment_comments add constraint neurocomment_comments_status_check check (status in (
  'found', 'analyzing', 'relevant', 'awaiting_generation', 'generating', 'generated',
  'awaiting_approval', 'approved', 'sending', 'sent', 'rejected', 'failed'));

alter table neurocomment_comments
  add column if not exists relevance_score integer check (relevance_score between 0 and 100),
  add column if not exists analysis jsonb,
  add column if not exists discussion jsonb,
  -- relevance | spam | unsuitable | quality | user | unavailable | stale | ai
  add column if not exists reject_reason text,
  add column if not exists regenerations integer not null default 0,
  add column if not exists quality_score integer check (quality_score between 0 and 100),
  add column if not exists selected_variant_id uuid,
  add column if not exists needs_review boolean not null default false,
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text check (approved_by in ('user', 'rules')),
  add column if not exists analyzed_at timestamptz,
  add column if not exists generated_at timestamptz,
  add column if not exists telegram_message_id bigint,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists neurocomment_comments_status_idx on neurocomment_comments (status, created_at desc);
create index if not exists neurocomment_comments_channel_created_idx on neurocomment_comments (channel_id, created_at desc);

create table if not exists neurocomment_variants (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references neurocomment_comments(id) on delete cascade,
  -- Which generation round produced it: 0 is the first, each regeneration adds one.
  round integer not null default 0,
  text text not null,
  angle text not null default '',
  original_text text,
  edited boolean not null default false,
  quality_score integer check (quality_score between 0 and 100),
  quality jsonb,
  passed boolean,
  created_at timestamptz not null default now()
);
create index if not exists neurocomment_variants_comment_idx on neurocomment_variants (comment_id, created_at);

alter table neurocomment_comments drop constraint if exists neurocomment_comments_selected_variant_fk;
alter table neurocomment_comments add constraint neurocomment_comments_selected_variant_fk
  foreign key (selected_variant_id) references neurocomment_variants(id) on delete set null;

-- Operation log: every stage of every post leaves a line, so failures can be traced without the worker console.
create table if not exists neurocomment_events (
  id bigserial primary key,
  comment_id uuid references neurocomment_comments(id) on delete cascade,
  stage text not null check (stage in ('scan', 'analysis', 'generation', 'quality', 'moderation', 'publish', 'system')),
  level text not null default 'info' check (level in ('info', 'warning', 'error')),
  message text not null,
  details jsonb,
  created_at timestamptz not null default now()
);
create index if not exists neurocomment_events_created_idx on neurocomment_events (created_at desc);
create index if not exists neurocomment_events_comment_idx on neurocomment_events (comment_id, created_at);

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality'));
