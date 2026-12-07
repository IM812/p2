import { q } from '../server/db'
import type { ID } from '../types'
import { logEvent } from './events'

const CATEGORY_CHAT_COLUMNS = ['bot_chat_id', 'bot_keywords_chat', 'bot_applications_chat', 'bot_replies_chat', 'reply_test_chat']
const SETTINGS_CHAT_KEYS = [
  ['alertsChatId', 'alertsTopicId'],
  ['summaryChatId', 'summaryTopicId'],
] as const

/**
 * A basic group upgraded to a supergroup (history made visible, topics enabled, etc.) gets a new -100… ID and the old
 * one stops accepting messages. Every place that points at the old ID is switched to the new one. Idempotent: Telegram
 * reports the upgrade twice (migrate_to in the old chat, migrate_from in the new one) and sends can fail afterwards too.
 * Returns how many settings were switched.
 */
export async function followGroupMigration(oldId: string, newId: string): Promise<number> {
  if (!oldId || !newId || oldId === newId) return 0
  let switched = 0

  await q(`update bot_chats set bot_status = 'left', can_post = false, updated_at = now() where chat_id = $1`, [oldId])
  await q(`update bot_chat_members set bot_status = 'left', can_post = false, updated_at = now() where chat_id = $1`, [oldId])

  const swap = (col: string) => `${col} = case when ${col} = $1 then $2 else ${col} end`
  const delivery = await q<{ id: ID; name: string }>(
    `update categories set ${CATEGORY_CHAT_COLUMNS.map(swap).join(', ')} where $1 in (${CATEGORY_CHAT_COLUMNS.join(', ')}) returning id, name`,
    [oldId, newId],
  )
  for (const c of delivery) {
    switched++
    await logEvent({
      level: 'warning',
      type: 'settings_changed',
      categoryId: c.id,
      summary: `Группа бота стала супергруппой: ID ${oldId} заменён на ${newId} в категории «${c.name}»`,
    }).catch(() => {})
  }

  const activity = await q<{ id: ID; name: string }>(
    `update categories set chat_activity = jsonb_set(chat_activity::jsonb, '{reportChatId}', to_jsonb($2::text))
     where chat_activity->>'reportChatId' = $1 returning id, name`,
    [oldId, newId],
  )
  for (const c of activity) {
    switched++
    await logEvent({
      level: 'warning',
      type: 'settings_changed',
      categoryId: c.id,
      summary: `Группа отчётов общения стала супергруппой: ID ${oldId} заменён на ${newId} в категории «${c.name}»`,
    }).catch(() => {})
  }

  const reports = await q<{ category_id: ID }>(
    `update category_reports set chat_id = $2, topic_id = null, updated_at = now() where chat_id = $1 returning category_id`,
    [oldId, newId],
  )
  for (const r of reports) {
    switched++
    await logEvent({
      level: 'warning',
      type: 'settings_changed',
      categoryId: r.category_id,
      summary: `Группа отчётов категории стала супергруппой: ID ${oldId} заменён на ${newId}`,
    }).catch(() => {})
  }

  for (const [chatKey, topicKey] of SETTINGS_CHAT_KEYS) {
    const moved = await q(
      `update app_settings set data = jsonb_set(jsonb_set(data::jsonb, '{${chatKey}}', to_jsonb($2::text)), '{${topicKey}}', 'null'::jsonb)
       where id = 1 and data->>'${chatKey}' = $1 returning id`,
      [oldId, newId],
    )
    if (moved.length) {
      switched++
      await logEvent({
        level: 'warning',
        type: 'settings_changed',
        summary: `Группа ${chatKey === 'alertsChatId' ? 'тревог' : 'сводки'} стала супергруппой: ID ${oldId} заменён на ${newId}`,
      }).catch(() => {})
    }
  }

  return switched
}
