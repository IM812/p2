import bigInt from 'big-integer'
import { Api } from 'telegram'
import { q } from '../server/db'
import type { ID } from '../types'
import { queueDialog } from './delivery'
import { queueDialogReply } from './dialog'
import { errorText } from './events'
import type { ClientProvider } from './tg-client'

const POLL_EVERY_SECONDS = 60

function describe(m: Api.Message) {
  if (m.message?.trim()) return m.message
  if (m.media instanceof Api.MessageMediaPhoto) return '[Фото]'
  if (m.media instanceof Api.MessageMediaDocument) return '[Файл или голосовое сообщение]'
  if (m.media) return '[Вложение]'
  return '[Сообщение без текста]'
}

/**
 * Reads new messages in private dialogs that started with a reply to an application and queues them for the
 * "replies" topic. Only dialogs whose category forwards replies to the bot are polled; each stays open 7 days
 * after the last message.
 */
export async function pollConversations(provider: ClientProvider, opts: { deadline: number; limit?: number }) {
  const due = await q<{ id: ID; application_id: ID; account_id: ID; peer_telegram_id: string; peer_access_hash: string | null; last_message_id: string }>(
    `select cv.id, cv.application_id, cv.account_id, cv.peer_telegram_id, cv.peer_access_hash, cv.last_message_id::text
     from conversations cv
     join applications ap on ap.id = cv.application_id
     join categories cat on cat.id = ap.category_id
     join telegram_accounts acc on acc.id = cv.account_id
     where cv.kind = 'private' and cv.active_until > now() and cv.peer_telegram_id is not null
       and ((cat.bot_send_replies and coalesce(nullif(cat.bot_replies_chat, ''), cat.bot_chat_id) <> '')
            or (coalesce((cat.dialog->>'enabled')::boolean, false) and cv.mode = 'auto'))
       and acc.session_encrypted is not null and acc.status = 'active'
       and (cv.last_polled_at is null or cv.last_polled_at < now() - make_interval(secs => $1))
     order by cv.last_polled_at nulls first
     limit $2`,
    [POLL_EVERY_SECONDS, opts.limit ?? 25],
  )
  let forwarded = 0
  const errors: string[] = []
  for (const cv of due) {
    if (Date.now() > opts.deadline) break
    await q('update conversations set last_polled_at = now() where id = $1', [cv.id])
    if (!cv.peer_access_hash) continue
    try {
      const { client } = await provider(cv.account_id)
      const peer = new Api.InputPeerUser({ userId: bigInt(cv.peer_telegram_id), accessHash: bigInt(cv.peer_access_hash) })
      const messages = await client.getMessages(peer, { minId: Number(cv.last_message_id), limit: 50 })
      const fresh = messages.filter((m): m is Api.Message => m instanceof Api.Message).sort((a, b) => a.id - b.id)
      // Lines the panel itself sent are already stored; anything else outgoing was typed by a person.
      const ownTexts = new Set(
        (
          await q<{ text: string }>(
            `select text from conversation_messages where conversation_id = $1 and direction = 'out' order by created_at desc limit 50`,
            [cv.id],
          )
        ).map((r) => r.text.trim()),
      )
      let maxId = Number(cv.last_message_id)
      let lastIncoming: ID | null = null
      for (const m of fresh) {
        maxId = Math.max(maxId, m.id)
        const row = await q<{ id: ID }>(
          `insert into conversation_messages (conversation_id, direction, telegram_message_id, text, created_at)
           values ($1, $2, $3, $4, to_timestamp($5)) on conflict (conversation_id, telegram_message_id) do nothing returning id`,
          [cv.id, m.out ? 'out' : 'in', m.id, describe(m), m.date],
        )
        if (row[0]) {
          await queueDialog(row[0].id, cv.application_id)
          if (!m.out) lastIncoming = row[0].id
          forwarded++
        }
      }
      // A human answering from the account's own Telegram takes the dialog over; the AI never talks over them.
      const humanReplied = fresh.some((m) => m.out && !(m.message && ownTexts.has(m.message.trim())))
      if (humanReplied) {
        await q(
          `update conversations set mode = 'handoff', mode_reason = 'Оператор ответил вручную', mode_changed_at = now() where id = $1 and mode = 'auto'`,
          [cv.id],
        )
      } else if (lastIncoming) {
        await queueDialogReply(cv.id, lastIncoming)
      }
      if (maxId > Number(cv.last_message_id)) {
        await q(`update conversations set last_message_id = $2, active_until = now() + interval '7 days' where id = $1`, [cv.id, maxId])
      }
    } catch (err) {
      errors.push(`Переписка ${cv.id.slice(0, 8)}: ${errorText(err)}`)
    }
  }
  return { forwarded, errors }
}
