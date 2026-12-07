import { normalizeThread, THREAD_SIZE, THREAD_WINDOW_MINUTES } from '../pipeline/thread'
import type { ID, MessageThread } from '../types'
import { q, q1 } from './db'

export interface ThreadSource {
  id: ID
  chat_id: ID
  telegram_message_id: string | number
  author_telegram_id: string | null
  sent_at: Date | string | null
  reply_to_message_id: string | number | null
  reply_to_text: string | null
  reply_to_author: string | null
  thread: unknown
}

/**
 * Context is frozen the first time the message is evaluated: retries, the lead card and the panel then show
 * exactly what the AI saw, and later messages in the chat never leak into it.
 */
export async function loadThread(m: ThreadSource, size: number = THREAD_SIZE): Promise<MessageThread> {
  const saved = normalizeThread(m.thread)
  if (saved) return saved

  const tgId = Number(m.telegram_message_id)
  const replyId = m.reply_to_message_id === null ? null : Number(m.reply_to_message_id)
  const sentAt = m.sent_at ? new Date(m.sent_at) : new Date()

  let replyTo: MessageThread['replyTo'] = null
  if (replyId !== null) {
    let text = m.reply_to_text
    let author = m.reply_to_author
    let authorId: string | null = null
    const stored = await q1<{ text: string; author_name: string; author_telegram_id: string | null }>(
      'select text, author_name, author_telegram_id from incoming_messages where chat_id = $1 and telegram_message_id = $2 limit 1',
      [m.chat_id, replyId],
    )
    if (stored) {
      text = stored.text
      author = stored.author_name
      authorId = stored.author_telegram_id
    }
    if (text?.trim()) replyTo = { author: author ?? '', text: text.slice(0, 2000), sameAuthor: !!authorId && authorId === m.author_telegram_id }
  }

  // One row per Telegram message: a chat watched by several categories stores a copy for each.
  const rows = await q<{ author_name: string; author_telegram_id: string | null; text: string }>(
    `select author_name, author_telegram_id, text from (
       select distinct on (telegram_message_id) telegram_message_id, author_name, author_telegram_id, text
       from incoming_messages
       where chat_id = $1 and telegram_message_id < $2 and telegram_message_id is distinct from $3
         and sent_at between $4::timestamptz - make_interval(mins => $5) and $4::timestamptz
       order by telegram_message_id desc
     ) x order by telegram_message_id desc limit $6`,
    [m.chat_id, tgId, replyId, sentAt, THREAD_WINDOW_MINUTES, Math.min(10, Math.max(1, Math.round(size) || THREAD_SIZE))],
  )
  const thread: MessageThread = {
    replyTo,
    before: rows
      .reverse()
      .map((r) => ({ author: r.author_name, text: r.text.slice(0, 1000), sameAuthor: !!r.author_telegram_id && r.author_telegram_id === m.author_telegram_id })),
  }
  // Per row: each category copy keeps its own snapshot, since categories may take a different number of messages.
  await q('update incoming_messages set thread = $2::jsonb where id = $1 and thread is null', [m.id, JSON.stringify(thread)])
  return thread
}
