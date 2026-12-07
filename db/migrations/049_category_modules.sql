-- Extra functions connected to a category (beyond the parser). Shown as toggles; off hides the settings and stops the function.
alter table categories add column if not exists modules text[];

update categories c set modules = array_remove(array[
    case when c.reply_enabled or coalesce((c.dialog->>'enabled')::boolean, false) then 'replies' end,
    case when c.bot_send_keywords or c.bot_send_applications or c.bot_send_replies then 'bot' end,
    case when exists (select 1 from neurocomment_campaigns n where n.category_id = c.id) then 'neurocommenting' end,
    case when coalesce((c.invite_settings->>'enabled')::boolean, false)
           or coalesce((c.invite_settings->'joinActivity'->>'enabled')::boolean, false)
           or coalesce((c.invite_settings->'chatAuthors'->>'enabled')::boolean, false) then 'invite' end,
    case when coalesce((c.vk_settings->>'enabled')::boolean, false) then 'vk' end
  ], null)
where c.modules is null;

alter table categories alter column modules set default '{}';
update categories set modules = '{}' where modules is null;
alter table categories alter column modules set not null;
