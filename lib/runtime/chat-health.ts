import { q, q1 } from '../server/db'
import type { ID } from '../types'

/** Lost chats per day that always raises an alert unless the setting says otherwise. */
export const DEFAULT_LOSS_THRESHOLD = 10
/** Hours without a new application before a category is reported as silent. */
export const DEFAULT_NO_APPLICATIONS_HOURS = 8

const SPIKE_MIN = 5
const SPIKE_FACTOR = 3
const WATCH_DAYS = 7

export interface ChatLossAccount {
  accountId: ID
  name: string
  lost24: number
  lost7: number
  chats: number
}

export interface ChatLossReport {
  lost24: number
  lost7: number
  /** Average lost chats per day over the seven days before the last 24 hours. */
  usualPerDay: number
  /** Why the last 24 hours look abnormal; null when they do not. */
  spike: string | null
  accounts: ChatLossAccount[]
  recent: { title: string; accountName: string; at: string }[]
  daily: { day: string; count: number }[]
}

export function lossSpike(lost24: number, usualPerDay: number, threshold: number): string | null {
  if (threshold <= 0) return null
  if (lost24 >= threshold) return `потеряно ${lost24} чатов за сутки (порог ${threshold})`
  if (lost24 >= SPIKE_MIN && lost24 >= usualPerDay * SPIKE_FACTOR) {
    return `резкий рост: ${lost24} потерянных чатов за сутки, обычно около ${usualPerDay.toFixed(1)}`
  }
  return null
}

export async function getChatLossReport(timezone: string, threshold: number): Promise<ChatLossReport> {
  const [accounts, prev, recent, daily] = await Promise.all([
    q<{ id: ID; name: string; lost24: number; lost7: number; chats: number }>(
      `select a.id, a.display_name as name,
              count(l.id) filter (where l.lost_at >= now() - interval '24 hours')::int as lost24,
              count(l.id) filter (where l.lost_at >= now() - interval '7 days')::int as lost7,
              (select count(*)::int from telegram_chats c where c.account_id = a.id and c.status <> 'unavailable') as chats
       from telegram_accounts a
       left join chat_losses l on l.account_id = a.id and l.lost_at >= now() - interval '8 days'
       group by a.id, a.display_name
       order by lost24 desc, lost7 desc, a.display_name`,
    ),
    q1<{ n: number }>(
      `select count(*)::int as n from chat_losses where lost_at >= now() - interval '8 days' and lost_at < now() - interval '24 hours'`,
    ),
    q<{ title: string; name: string; at: Date }>(
      `select l.title, a.display_name as name, l.lost_at as at
       from chat_losses l join telegram_accounts a on a.id = l.account_id
       where l.lost_at >= now() - interval '24 hours' order by l.lost_at desc limit 12`,
    ),
    q<{ day: string; count: number }>(
      `select to_char(d::date, 'YYYY-MM-DD') as day, count(l.id)::int as count
       from generate_series((now() at time zone $1::text)::date - 6, (now() at time zone $1::text)::date, interval '1 day') d
       left join chat_losses l on (l.lost_at at time zone $1::text)::date = d::date
       group by d order by d`,
      [timezone],
    ),
  ])
  const lost24 = accounts.reduce((s, a) => s + a.lost24, 0)
  const lost7 = accounts.reduce((s, a) => s + a.lost7, 0)
  const usualPerDay = (prev?.n ?? 0) / 7
  return {
    lost24,
    lost7,
    usualPerDay,
    spike: lossSpike(lost24, usualPerDay, threshold),
    accounts: accounts.map((a) => ({ accountId: a.id, name: a.name, lost24: a.lost24, lost7: a.lost7, chats: a.chats })),
    recent: recent.map((r) => ({ title: r.title || 'Без названия', accountName: r.name, at: new Date(r.at).toISOString() })),
    daily,
  }
}

export async function pruneChatLosses() {
  await q(`delete from chat_losses where lost_at < now() - interval '90 days'`)
}

export interface SilentCategory {
  id: ID
  name: string
  silent: boolean
  /** Hours since the last application, or since the category appeared when it never had one. */
  hours: number
  reason: string
}

function describeSilence(r: {
  status: string
  updated_at: Date
  chats: number
  received: number
  passed: number
  rejected: number
}, hours: number) {
  if (r.status === 'paused') return `категория на паузе с ${new Date(r.updated_at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} МСК`
  if (r.chats === 0) return 'в категории нет чатов в мониторинге'
  if (r.received === 0) return `за последние ${hours} ч в её чатах не было ни одного сообщения`
  if (r.passed === 0) return `за ${hours} ч пришло ${r.received} сообщений, но ни одно не прошло фильтр — проверьте ключевые слова`
  if (r.rejected > 0) return `за ${hours} ч ${r.passed} сообщений прошли фильтр, AI № 1 отказал ${r.rejected} — проверьте промпт и описание категории`
  return `за ${hours} ч пришло ${r.received} сообщений, ${r.passed} прошли фильтр, заявок не вышло`
}

/**
 * Categories that should produce applications but have not for `hours` hours.
 * Active categories always count; a paused one counts only if it was producing recently,
 * so old test categories do not nag.
 */
export async function getSilentCategories(hours: number): Promise<SilentCategory[]> {
  const rows = await q<{ id: ID; name: string; status: string; created_at: Date; updated_at: Date; last_app: Date | null; chats: number }>(
    `select c.id, c.name, c.status, c.created_at, c.updated_at,
            (select max(ap.created_at) from applications ap where ap.category_id = c.id) as last_app,
            (select count(*)::int from telegram_chats ch where ch.category_id = c.id and ch.status = 'active') as chats
     from categories c`,
  )
  const now = Date.now()
  const out: SilentCategory[] = []
  for (const r of rows) {
    const since = new Date(r.last_app ?? r.created_at).getTime()
    const elapsed = (now - since) / 3_600_000
    const watched = r.status === 'active' || (r.last_app !== null && now - new Date(r.last_app).getTime() < WATCH_DAYS * 86_400_000)
    const silent = watched && elapsed >= hours
    out.push({
      id: r.id,
      name: r.name,
      silent,
      hours: Math.floor(elapsed),
      // The message counts only explain a silence, and the window holds millions of messages (a full count took up to
      // 80 s, past the statement timeout), so they are counted only for categories that are actually silent.
      reason: silent ? describeSilence({ ...r, ...(await windowCounts(r.id, r.status, r.chats, hours)) }, hours) : '',
    })
  }
  return out
}

async function windowCounts(categoryId: ID, status: string, chats: number, hours: number) {
  if (status === 'paused' || chats === 0) return { received: 0, passed: 0, rejected: 0 }
  const row = await q1<{ received: number; passed: number; rejected: number }>(
    `select count(*)::int as received,
            count(*) filter (where r.filter_passed)::int as passed,
            count(*) filter (where r.outcome = 'ai1_rejected')::int as rejected
     from incoming_messages m join processing_results r on r.message_id = m.id
     where m.category_id = $1 and m.received_at >= now() - make_interval(hours => $2)`,
    [categoryId, hours],
  )
  return row ?? { received: 0, passed: 0, rejected: 0 }
}

export function hoursText(hours: number) {
  if (hours >= 48) return `${Math.floor(hours / 24)} дн.`
  return `${hours} ч`
}
