import { Api, type TelegramClient } from 'telegram'
import { q } from '../server/db'
import type { FoundChat, SpamStatus } from '../api/insights'
import type { ID } from '../types'
import { errorText, logEvent, sleep } from './events'

const RU_MONTHS: Record<string, number> = {
  январ: 0, феврал: 1, март: 2, апрел: 3, ма: 4, июн: 5, июл: 6, август: 7, сентябр: 8, октябр: 9, ноябр: 10, декабр: 11,
}

function parseRuDate(text: string): Date | null {
  const m = text.match(/(\d{1,2})\s+([а-яё]+)\s+(\d{4})(?:[^\d]+(\d{1,2}):(\d{2}))?/i)
  if (!m) return null
  const word = m[2].toLowerCase()
  const key = Object.keys(RU_MONTHS).sort((a, b) => b.length - a.length).find((k) => word.startsWith(k))
  if (key === undefined) return null
  const d = new Date(Date.UTC(Number(m[3]), RU_MONTHS[key], Number(m[1]), Number(m[4] ?? 0), Number(m[5] ?? 0)))
  return Number.isNaN(d.getTime()) ? null : d
}

function parseEnDate(text: string): Date | null {
  const m = text.match(/(?:released|lifted|removed)[^\d]{0,20}(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}(?:,?\s+\d{1,2}:\d{2})?(?:\s*UTC)?)/i)
  if (!m) return null
  const d = new Date(m[1].replace(',', ''))
  return Number.isNaN(d.getTime()) ? null : d
}

/** @SpamBot answers in the account's language; both Russian and English replies are understood. */
export function parseSpamBotReply(reply: string): { status: SpamStatus; limitedUntil: Date | null } {
  const text = reply.trim()
  if (!text) return { status: 'unknown', limitedUntil: null }
  if (/no limits are currently applied|free as a bird|свободен от каких-либо ограничений|нет никаких ограничений|ограничений нет/i.test(text)) {
    return { status: 'clean', limitedUntil: null }
  }
  if (/limited|restricted|unfortunately|к сожалению|ограничен|жалоб|не можете писать|can.?t send messages/i.test(text)) {
    return { status: 'limited', limitedUntil: parseEnDate(text) ?? (/снят|сняты|освобожд/i.test(text) ? parseRuDate(text) : null) }
  }
  return { status: 'unknown', limitedUntil: null }
}

export async function checkSpamBot(client: TelegramClient, accountId: ID) {
  const bot = await client.getInputEntity('SpamBot')
  const [last] = await client.getMessages(bot, { limit: 1 })
  const afterId = last?.id ?? 0
  await client.sendMessage(bot, { message: '/start' })
  let reply = ''
  for (let i = 0; i < 10 && !reply; i++) {
    await sleep(1500)
    const messages = await client.getMessages(bot, { limit: 5 })
    reply = messages.find((m) => m.id > afterId && !m.out && m.message)?.message ?? ''
  }
  const parsed = parseSpamBotReply(reply)
  await q(
    `insert into account_spam_checks (account_id, status, limited_until, reply) values ($1, $2, $3, $4)`,
    [accountId, parsed.status, parsed.limitedUntil, reply.slice(0, 2000)],
  )
  if (parsed.status === 'limited') {
    await logEvent({
      level: 'warning',
      type: 'telegram_api_error',
      accountId,
      summary: `@SpamBot: аккаунт ограничен${parsed.limitedUntil ? ` до ${parsed.limitedUntil.toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`,
    })
  }
  return parsed
}

/** Daily automatic @SpamBot check: a few accounts per cycle, so Telegram never sees a burst. */
export async function scheduleSpamChecks(perCycle = 2) {
  const due = await q<{ id: ID }>(
    `select a.id from telegram_accounts a
     where a.session_encrypted is not null and a.status = 'active'
       and not exists (select 1 from account_spam_checks s where s.account_id = a.id and s.checked_at > now() - interval '24 hours')
       and not exists (select 1 from worker_commands w where w.account_id = a.id and w.type = 'check_spambot'
                       and (w.status in ('pending', 'running') or w.created_at > now() - interval '6 hours'))
     order by a.created_at limit $1`,
    [perCycle],
  )
  for (const r of due) {
    await q(`insert into worker_commands (type, account_id, payload) values ('check_spambot', $1, '{}'::jsonb)`, [r.id])
  }
  if (due.length) await q(`select pg_notify('worker_commands', 'check_spambot')`)
  return due.length
}

function chatUsername(chat: Api.Channel): string | null {
  return chat.username ?? chat.usernames?.find((u) => u.active)?.username ?? null
}

/** Global Telegram search (contacts.Search): public groups and channels matching the query. */
export async function searchTelegramChats(client: TelegramClient, query: string): Promise<FoundChat[]> {
  const result = await client.invoke(new Api.contacts.Search({ q: query, limit: 100 }))
  const found: FoundChat[] = []
  for (const chat of result.chats) {
    if (!(chat instanceof Api.Channel)) continue
    const username = chatUsername(chat)
    found.push({
      title: chat.title,
      username,
      link: username ? `https://t.me/${username}` : null,
      members: chat.participantsCount ?? null,
      kind: chat.megagroup || chat.gigagroup ? 'group' : chat.broadcast ? 'channel' : 'unknown',
      about: '',
      inCatalog: false,
    })
  }
  return found
}

export async function runChatSearch(client: TelegramClient, searchId: ID) {
  const row = await q<{ query: string }>(`select query from chat_searches where id = $1 and status = 'pending'`, [searchId])
  if (!row.length) return
  try {
    const queries = [...new Set(row[0].query.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 5)
    const merged = new Map<string, FoundChat>()
    for (const query of queries) {
      for (const chat of await searchTelegramChats(client, query)) merged.set(chat.username ?? chat.title, chat)
      await sleep(800)
    }
    await q(`update chat_searches set status = 'done', results = $2::jsonb, finished_at = now() where id = $1`, [searchId, JSON.stringify([...merged.values()])])
  } catch (err) {
    await q(`update chat_searches set status = 'failed', error = $2, finished_at = now() where id = $1`, [searchId, errorText(err)])
    throw err
  }
}
