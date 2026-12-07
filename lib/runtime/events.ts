import { q } from '../server/db'
import { humanizeError } from '../error-explain'
import type { EventLevel, EventType, ID } from '../types'

export async function logEvent(e: {
  level: EventLevel
  type: EventType
  accountId?: ID | null
  chatId?: ID | null
  categoryId?: ID | null
  messageId?: ID | null
  summary: string
  details?: Record<string, unknown>
}) {
  if (e.level !== 'info') {
    const readable = humanizeError(e.summary)
    if (readable !== e.summary) e = { ...e, summary: readable, details: { ...e.details, raw: e.details?.raw ?? e.summary } }
  }
  try {
    await q(
      `insert into system_events (level, type, account_id, chat_id, category_id, message_id, summary, details)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [e.level, e.type, e.accountId ?? null, e.chatId ?? null, e.categoryId ?? null, e.messageId ?? null, e.summary, e.details ? JSON.stringify(e.details) : null],
    )
  } catch (err) {
    console.error('[runtime] failed to write event', err)
  }
  const line = `[runtime] ${e.level.toUpperCase()} ${e.type}: ${e.summary}`
  if (e.level === 'error') console.error(line)
  else console.log(line)
}

export async function setAccountState(accountId: ID, status: string, lastError: string | null) {
  await q(`update telegram_accounts set status = $2, last_error = $3, updated_at = now() where id = $1`, [accountId, status, lastError])
}

export function telegramErrorCode(err: unknown) {
  return (err as { errorMessage?: string } | null)?.errorMessage ?? null
}

/** FLOOD_WAIT_X / SLOWMODE_WAIT_X → seconds to wait, otherwise null. */
export function floodWaitSeconds(err: unknown) {
  const seconds = (err as { seconds?: number } | null)?.seconds
  if (typeof seconds === 'number') return seconds
  const m = telegramErrorCode(err)?.match(/^(?:FLOOD|SLOWMODE)_WAIT_(\d+)$/)
  return m ? Number(m[1]) : null
}

export function errorText(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
