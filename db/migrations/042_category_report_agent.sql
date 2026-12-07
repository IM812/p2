-- Daily AI analyst: diagnoses the funnel, noisy sources and chat losses, posted after the category report.
alter table category_reports add column if not exists agent_enabled boolean not null default false;

alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging',
  'report_agent'));
