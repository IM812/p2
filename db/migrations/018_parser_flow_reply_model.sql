-- Model for AI-written replies, per category; '' means the workspace default.
alter table categories add column if not exists reply_model text not null default '';

-- Leads are forwarded only after the parser group has seen the message, so the leads stream requires the parser stream.
update categories set bot_send_applications = false where bot_send_applications and not bot_send_keywords;
