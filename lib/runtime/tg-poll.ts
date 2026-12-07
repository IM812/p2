import { Api, type TelegramClient } from 'telegram'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { replyInfo, resolveMonitoredChat, senderInfo, storeIncoming, upsertChat } from './tg-chats'
import { describeEntity } from './tg-client'

const PER_CHAT_LIMIT = 50
// Dialogs come newest-first; with up to 500 chats per account a busy tick can push active chats past the first hundred.
const DIALOG_LIMIT = 250

/**
 * Serverless catch-up: one GetDialogs call reveals which chats have messages newer than the stored checkpoint,
 * then only those chats are read. New chats start from "now" — history is never back-filled.
 */
export async function pollAccount(client: TelegramClient, accountId: ID, deadline: number) {
  let stored = 0
  const dialogs = await client.getDialogs({ limit: DIALOG_LIMIT })
  // One query for all known chats: the database is remote, so a lookup per dialog dominated the tick.
  const known = new Map(
    (
      await q<{ id: ID; telegram_id: string; last_message_id: string | null; access_hash: string | null }>(
        'select id, telegram_id, last_message_id, access_hash from telegram_chats where account_id = $1',
        [accountId],
      )
    ).map((r) => [r.telegram_id, r]),
  )
  for (const dialog of dialogs) {
    if (Date.now() > deadline) break
    const info = describeEntity(dialog.entity)
    if (!info || !dialog.id) continue
    const telegramId = dialog.id.toString()
    const top = dialog.message?.id ?? 0
    const row = known.get(telegramId)
    if (!row) {
      await upsertChat(accountId, telegramId, info, dialog.message?.message ?? null, dialog.date ? new Date(dialog.date * 1000) : null, top)
      continue
    }
    if (!row.access_hash && info.accessHash) await q('update telegram_chats set access_hash = $2 where id = $1', [row.id, info.accessHash])
    const last = row.last_message_id === null ? null : Number(row.last_message_id)
    if (last === null || top <= last) {
      if (last === null) await q('update telegram_chats set last_message_id = $2 where id = $1', [row.id, top])
      continue
    }
    const chat = await resolveMonitoredChat(accountId, telegramId)
    if (!chat) {
      await q('update telegram_chats set last_message_id = $2 where id = $1', [row.id, top])
      continue
    }
    const messages = await client.getMessages(dialog.entity, { minId: last, limit: PER_CHAT_LIMIT })
    for (const msg of [...messages].reverse()) {
      if (!(msg instanceof Api.Message) || msg.out || !msg.message) continue
      const sender = senderInfo(msg.sender ?? (await msg.getSender().catch(() => undefined)))
      if (sender.skip) continue
      const ok = await storeIncoming(accountId, chat, {
        messageId: msg.id,
        text: msg.message,
        date: msg.date,
        senderId: sender.id ?? msg.senderId?.toString() ?? null,
        senderAccessHash: sender.accessHash,
        authorName: sender.name,
        authorUsername: sender.username,
        replyTo: await replyInfo(chat.id, msg),
      })
      if (ok) stored++
    }
    await q('update telegram_chats set last_message_id = greatest(coalesce(last_message_id, 0), $2) where id = $1', [row.id, top])
  }
  await q(`update telegram_accounts set last_activity_at = now() where id = $1`, [accountId])
  return stored
}
