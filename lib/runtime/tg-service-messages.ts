import type { TelegramClient } from 'telegram'
import { q } from '../server/db'
import type { ID } from '../types'

/** The official "Telegram" account that sends login codes and new-device alerts. */
export const TELEGRAM_SERVICE_USER_ID = '777000'

const CODE_PATTERNS = [
  /(?:code|код)[^\d\n]{0,40}?(\d{5,6})\b/i,
  // my.telegram.org web login codes are alphanumeric.
  /(?:login code|код для входа)[^:\n]*:\s*([A-Za-z0-9_-]{8,})/i,
  /\b(\d{5,6})\b/,
]

export function extractLoginCode(text: string): string | null {
  for (const re of CODE_PATTERNS) {
    const m = text.match(re)
    if (m) return m[1]
  }
  return null
}

export interface ServiceMessageInput {
  id: number
  text: string
  date: number
}

export async function storeServiceMessages(accountId: ID, messages: ServiceMessageInput[]) {
  for (const m of messages) {
    if (!m.text.trim()) continue
    await q(
      `insert into account_service_messages (account_id, telegram_message_id, text, code, sent_at)
       values ($1, $2, $3, $4, to_timestamp($5)) on conflict (account_id, telegram_message_id) do nothing`,
      [accountId, m.id, m.text.slice(0, 4000), extractLoginCode(m.text), m.date],
    )
  }
  await q(`delete from account_service_messages where account_id = $1 and sent_at < now() - interval '3 days'`, [accountId])
}

/** Reads the latest messages from Telegram (777000) — e.g. the code sent when logging in from another device. */
export async function fetchServiceMessages(client: TelegramClient, accountId: ID) {
  let peer
  try {
    peer = await client.getInputEntity(TELEGRAM_SERVICE_USER_ID)
  } catch {
    // Not in the entity cache yet: loading recent dialogs caches it (the service chat is near the top after a new code).
    await client.getDialogs({ limit: 50 })
    peer = await client.getInputEntity(TELEGRAM_SERVICE_USER_ID).catch(() => null)
  }
  if (!peer) throw new Error('В аккаунте нет чата с Telegram (777000) — код ещё не приходил')
  const messages = await client.getMessages(peer, { limit: 10 })
  await storeServiceMessages(
    accountId,
    messages.map((m) => ({ id: m.id, text: m.message ?? '', date: m.date })),
  )
  return messages.length
}
