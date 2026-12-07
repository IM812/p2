-- A third generation round almost never passes the quality check (103 of 103 posts in a day failed it), yet it costs as
-- much as the first. One retry with the reviewer's notes is kept; the rest goes to moderation.
alter table neurocomment_campaigns alter column max_regenerations set default 1;
update neurocomment_campaigns set max_regenerations = 1 where max_regenerations > 1;

-- The quality check ran on the writing model because no model was chosen for it. Scoring a finished text does not need
-- it: the cheap model the settings page recommends for checks is used unless the operator picked one.
update app_settings
set data = data || jsonb_build_object('taskModels', coalesce(data->'taskModels', '{}'::jsonb) || '{"check": "google/gemini-2.5-flash-lite"}'::jsonb)
where id = 1 and coalesce(data->'taskModels'->>'check', '') = '';
