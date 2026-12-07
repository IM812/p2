import { q, q1, tx } from '../server/db'
import type { ID } from '../types'
import { BotApiError, botCall, botIdentity } from './bot'
import { decryptSession, encryptSession } from './crypto'
import { getSecret, setSecret } from './secrets'

export interface BotRow {
  id: ID
  token: string
  username: string
  name: string
  update_offset: string
}

let legacyChecked = false

/**
 * Before multi-bot support the single token lived in integration_secrets. It is moved into `bots` once, together with
 * the groups it had seen and the categories that used it, so existing delivery keeps working without re-setup.
 */
async function importLegacyBot() {
  if (legacyChecked) return
  const existing = await q1<{ n: number }>('select count(*)::int n from bots')
  if (existing!.n > 0) {
    legacyChecked = true
    return
  }
  const secret = await getSecret('bot_token')
  if (!secret) {
    legacyChecked = true
    return
  }
  const me = await botIdentity(secret.value).catch(() => null)
  await tx(async (client) => {
    const state = await q1<{ update_offset: string }>('select update_offset::text from bot_state where id = 1', [], client).catch(() => null)
    const bot = await q1<{ id: ID }>(
      `insert into bots (token_encrypted, telegram_id, username, name, update_offset) values ($1, $2, $3, $4, $5)
       on conflict (telegram_id) do nothing returning id`,
      [encryptSession(secret.value), me ? String(me.id) : null, me?.username ?? '', me?.first_name ?? '', state?.update_offset ?? 0],
      client,
    )
    if (!bot) return
    await q(
      `insert into bot_chat_members (bot_id, chat_id, bot_status, can_post) select $1, chat_id, bot_status, can_post from bot_chats on conflict do nothing`,
      [bot.id],
      client,
    )
    await q('update categories set bot_id = $1 where bot_id is null', [bot.id], client)
  })
  if (secret.source === 'panel') await setSecret('bot_token', null)
  legacyChecked = true
}

export async function listBotRows(): Promise<BotRow[]> {
  await importLegacyBot()
  const rows = await q<{ id: ID; token_encrypted: string; username: string; name: string; update_offset: string }>(
    'select id, token_encrypted, username, name, update_offset::text from bots order by created_at',
  )
  return rows.flatMap((r) => {
    const token = tryDecryptToken(r.token_encrypted)
    return token ? [{ id: r.id, token, username: r.username, name: r.name, update_offset: r.update_offset }] : []
  })
}

export const UNDECRYPTABLE_BOT_TOKEN = 'Токен не расшифровывается — вставьте токен этого бота в поле ниже, удалять бота не нужно'

/** A token encrypted under a previous SESSION_ENCRYPTION_KEY must not break every bot screen; it is re-added instead. */
export function tryDecryptToken(payload: string) {
  try {
    return decryptSession(payload)
  } catch (err) {
    console.error('[bots] cannot decrypt bot token: SESSION_ENCRYPTION_KEY changed?', err instanceof Error ? err.message : err)
    return null
  }
}

/** The category's bot; categories without a chosen bot fall back to the first one added. */
export async function botForCategory(botId: ID | null): Promise<BotRow> {
  await importLegacyBot()
  const row = await q1<{ id: ID; token_encrypted: string; username: string; name: string; update_offset: string }>(
    botId
      ? 'select id, token_encrypted, username, name, update_offset::text from bots where id = $1'
      : 'select id, token_encrypted, username, name, update_offset::text from bots order by created_at limit 1',
    botId ? [botId] : [],
  )
  if (!row) {
    throw new BotApiError(
      botId ? 'Бот категории удалён — выберите другого бота в категории' : 'Бот для заявок не подключён — добавьте его в Настройки → Интеграции',
      0,
      null,
    )
  }
  return { id: row.id, token: decryptSession(row.token_encrypted), username: row.username, name: row.name, update_offset: row.update_offset }
}

interface ChatMember {
  status: string
  can_send_messages?: boolean
  can_post_messages?: boolean
}

/** Telegram only reports group membership on change, so after a re-add every known group is asked directly. */
async function rediscoverGroups(botId: ID, token: string, telegramId: number) {
  const chats = await q<{ chat_id: string }>('select chat_id from bot_chats order by updated_at desc limit 300')
  let found = 0
  const queue = [...chats]
  async function worker() {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const m = await botCall<ChatMember>(token, 'getChatMember', { chat_id: c.chat_id, user_id: telegramId }, 8_000).catch(() => null)
      if (!m || m.status === 'left' || m.status === 'kicked') continue
      const canPost = m.status === 'restricted' ? m.can_send_messages !== false : m.can_post_messages !== false
      await q(
        `insert into bot_chat_members (bot_id, chat_id, bot_status, can_post) values ($1, $2, $3, $4)
         on conflict (bot_id, chat_id) do update set bot_status = excluded.bot_status, can_post = excluded.can_post, updated_at = now()`,
        [botId, c.chat_id, m.status, canPost],
      )
      found++
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker))
  return found
}

/**
 * Categories lose bot_id when a bot row is deleted. They are re-bound by the remembered Telegram bot ID, and — for
 * bindings lost before that was remembered — by their group, when this bot is the one sitting in it.
 */
async function restoreCategories(botId: ID, telegramId: string) {
  const byId = await q<{ id: ID }>('update categories set bot_id = $1 where bot_id is null and bot_telegram_id = $2 returning id', [botId, telegramId])
  const byGroup = await q<{ id: ID }>(
    `update categories c set bot_id = $1 where c.bot_id is null and c.bot_telegram_id is null and c.bot_chat_id <> ''
       and exists (select 1 from bot_chat_members m where m.bot_id = $1 and m.chat_id = c.bot_chat_id and m.bot_status not in ('left','kicked'))
     returning id`,
    [botId],
  )
  return byId.length + byGroup.length
}

export async function addBot(token: string) {
  await importLegacyBot()
  const me = await botIdentity(token)
  const row = await q1<{ id: ID }>(
    `insert into bots (token_encrypted, telegram_id, username, name) values ($1, $2, $3, $4)
     on conflict (telegram_id) do update set token_encrypted = excluded.token_encrypted, username = excluded.username, name = excluded.name, last_error = null
     returning id`,
    [encryptSession(token), String(me.id), me.username, me.first_name],
  )
  const groups = await rediscoverGroups(row!.id, token, me.id).catch((err) => {
    console.error('[bots] group rediscovery failed', err instanceof Error ? err.message : err)
    return 0
  })
  const categories = await restoreCategories(row!.id, String(me.id))
  return { id: row!.id, username: me.username, name: me.first_name, groups, categories }
}
