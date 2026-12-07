-- Учёт расходов AI для реплик спамеров в чатах.
alter table ai_calls drop constraint if exists ai_calls_stage_check;
alter table ai_calls add constraint ai_calls_stage_check check (stage in (
  'qualification', 'routing', 'reply', 'test', 'neurocomment', 'neurocomment_analysis', 'neurocomment_quality', 'dialog', 'provocation', 'tagging',
  'report_agent', 'reply_check', 'lead_analysis', 'base_message', 'vk_check', 'vk_reply', 'join_comment', 'chat_activity'));
