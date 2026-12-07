import { GLOBAL_RULE_PREFIX } from '../filter-engine'
import type { FilterRule, ID } from '../types'
import { q, q1 } from './db'

const CACHE_MS = 60_000
let cache: { at: number; rows: { value: string; match_mode: 'word' | 'substring' }[] } | null = null

export function invalidateGlobalStopWords() {
  cache = null
}

async function globalWords() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows
  const rows = await q<{ value: string; match_mode: 'word' | 'substring' }>('select value, match_mode from global_stop_words order by value').catch(() => [])
  cache = { at: Date.now(), rows }
  return rows
}

/** Workspace stop words as synthetic exclude rules of the category, checked before its own rules. */
export async function globalStopRules(categoryId: ID): Promise<FilterRule[]> {
  const rows = await globalWords()
  const byMode = { word: [] as string[], substring: [] as string[] }
  for (const r of rows) byMode[r.match_mode].push(r.value)
  return (['word', 'substring'] as const)
    .filter((mode) => byMode[mode].length)
    .map((mode) => ({
      id: `${GLOBAL_RULE_PREFIX}${mode}`,
      name: mode === 'word' ? 'Общие стоп-слова' : 'Общие стоп-слова (часть слова)',
      categoryId,
      chatId: null,
      type: 'exclude_any' as const,
      matchMode: mode,
      values: byMode[mode],
      priority: -1,
      active: true,
      createdAt: new Date(0).toISOString(),
    }))
}

const MATCH = `(b.category_id is null or b.category_id = $2)
  and ((b.telegram_id is not null and b.telegram_id = m.tid) or (b.username is not null and b.username = m.un))`

export async function checkAuthor(messageId: ID, categoryId: ID) {
  const row = await q1<{ blocked: { id: ID; reason: string; global: boolean } | null; exempt: boolean; today: number }>(
    `with m as (select author_telegram_id as tid, lower(nullif(author_username, '')) as un from incoming_messages where id = $1)
     select
       (select json_build_object('id', b.id, 'reason', b.reason, 'global', b.category_id is null) from blocked_authors b, m
        where b.kind = 'block' and ${MATCH} order by b.category_id nulls last limit 1) as blocked,
       exists (select 1 from blocked_authors b, m where b.kind = 'exempt' and ${MATCH}) as exempt,
       (select count(*)::int from m join incoming_messages om on om.author_telegram_id = m.tid and om.id <> $1
        join applications ap on ap.message_id = om.id
        where m.tid is not null and ap.category_id = $2 and ap.status <> 'dismissed' and ap.created_at >= now() - interval '24 hours') as today`,
    [messageId, categoryId],
  )
  if (!row) return { blocked: null, exempt: false, applicationsToday: 0 }
  let blocked: string | null = null
  if (row.blocked) {
    await q('update blocked_authors set hits = hits + 1, last_hit_at = now() where id = $1', [row.blocked.id])
    const scope = row.blocked.global ? 'общий чёрный список' : 'чёрный список категории'
    blocked = `Автор в чёрном списке (${scope})${row.blocked.reason ? `: ${row.blocked.reason}` : ''}`
  }
  return { blocked, exempt: row.exempt, applicationsToday: row.today }
}
