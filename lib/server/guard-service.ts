import 'server-only'
import { ServiceError } from '../api/service'
import { type AuthorEntry, type AuthorEntryKind, type GlobalStopWords, type GuardApi, parseAuthorLine } from '../api/guard'
import type { ID } from '../types'
import { q, q1, tx } from './db'
import { invalidateGlobalStopWords } from './lead-guard'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_IMPORT_LINES = 50_000
const MAX_STOP_WORDS = 5000

function assertUuid(v: unknown, what: string): asserts v is ID {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ServiceError(`${what}: некорректный идентификатор`)
}

const assertKind = (k: unknown): AuthorEntryKind => {
  if (k !== 'block' && k !== 'exempt') throw new ServiceError('Неизвестный тип списка')
  return k
}

const SELECT = `select b.*, c.name as category_name from blocked_authors b left join categories c on c.id = b.category_id`

function mapEntry(r: Record<string, unknown>): AuthorEntry {
  return {
    id: r.id as ID,
    kind: r.kind as AuthorEntryKind,
    telegramId: (r.telegram_id as string | null) ?? null,
    username: (r.username as string | null) ?? null,
    name: String(r.name ?? ''),
    categoryId: (r.category_id as ID | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    reason: String(r.reason ?? ''),
    hits: Number(r.hits ?? 0),
    lastHitAt: r.last_hit_at ? new Date(r.last_hit_at as string).toISOString() : null,
    createdAt: new Date(r.created_at as string).toISOString(),
  }
}

async function categoryOrNull(categoryId: ID | null) {
  if (categoryId === null) return null
  assertUuid(categoryId, 'Категория')
  if (!(await q1('select 1 from categories where id = $1', [categoryId]))) throw new ServiceError('Категория не найдена — обновите страницу')
  return categoryId
}

function cleanWords(list: unknown) {
  if (!Array.isArray(list)) throw new ServiceError('Некорректный список стоп-слов')
  return [...new Set(list.map((v) => String(v).trim().toLowerCase().replace(/ё/g, 'е')).filter((v) => v.length > 0 && v.length <= 100))]
}

async function stopWordsView(): Promise<GlobalStopWords> {
  const [rows, cats] = await Promise.all([
    q<{ value: string; match_mode: 'word' | 'substring' }>('select value, match_mode from global_stop_words order by value'),
    q1<{ total: number; using: number }>('select count(*)::int as total, count(*) filter (where use_global_stop_words)::int as using from categories'),
  ])
  return {
    word: rows.filter((r) => r.match_mode === 'word').map((r) => r.value),
    substring: rows.filter((r) => r.match_mode === 'substring').map((r) => r.value),
    categoriesUsing: cats?.using ?? 0,
    categoriesTotal: cats?.total ?? 0,
  }
}

export const guardService: GuardApi = {
  async listAuthorEntries(query) {
    const kind = assertKind(query.kind)
    const page = Math.max(1, Math.floor(Number(query.page) || 1))
    const pageSize = Math.min(200, Math.max(10, Math.floor(Number(query.pageSize) || 50)))
    const params: unknown[] = [kind]
    const where = ['b.kind = $1']
    const search = String(query.search ?? '').trim().replace(/^@/, '').toLowerCase()
    if (search) {
      params.push(`%${search}%`)
      where.push(`(b.telegram_id like $${params.length} or b.username like $${params.length} or lower(b.name) like $${params.length} or lower(b.reason) like $${params.length})`)
    }
    if (query.categoryId === 'global') where.push('b.category_id is null')
    else if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where.push(`b.category_id = $${params.length}`)
    }
    const sql = where.join(' and ')
    const [rows, total] = await Promise.all([
      q(`${SELECT} where ${sql} order by b.created_at desc, b.id limit ${pageSize} offset ${(page - 1) * pageSize}`, params),
      q1<{ n: number }>(`select count(*)::int as n from blocked_authors b where ${sql}`, params),
    ])
    return { items: rows.map(mapEntry), total: total?.n ?? 0, page, pageSize }
  },

  async addAuthorEntries(input) {
    const kind = assertKind(input.kind)
    const categoryId = await categoryOrNull(input.categoryId)
    const reason = String(input.reason ?? '').trim().slice(0, 300)
    const lines = String(input.text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (!lines.length) throw new ServiceError('Вставьте хотя бы одного автора: id, @username или ссылку t.me', 'text')
    if (lines.length > MAX_IMPORT_LINES) throw new ServiceError(`За раз — не больше ${MAX_IMPORT_LINES.toLocaleString('ru-RU')} строк`, 'text')
    const invalid: string[] = []
    const ids: (string | null)[] = []
    const names: (string | null)[] = []
    const seen = new Set<string>()
    for (const line of lines) {
      const parsed = parseAuthorLine(line)
      if (!parsed) {
        if (invalid.length < 50) invalid.push(line.slice(0, 80))
        continue
      }
      const key = `${parsed.telegramId ?? ''}|${parsed.username ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      ids.push(parsed.telegramId)
      names.push(parsed.username)
    }
    let added = 0
    // Batches keep a 50k-line import inside one statement size the database accepts.
    for (let i = 0; i < ids.length; i += 5000) {
      const res = await q<{ id: ID }>(
        `insert into blocked_authors (kind, telegram_id, username, category_id, reason)
         select $1, t.tid, t.un, $4, $5 from unnest($2::text[], $3::text[]) as t(tid, un)
         on conflict do nothing returning id`,
        [kind, ids.slice(i, i + 5000), names.slice(i, i + 5000), categoryId, reason],
      )
      added += res.length
    }
    return { added, duplicates: ids.length - added, invalid }
  },

  async deleteAuthorEntry(id) {
    assertUuid(id, 'Запись')
    await q('delete from blocked_authors where id = $1', [id])
  },

  async blockMessageAuthor(messageId, input) {
    assertUuid(messageId, 'Сообщение')
    const categoryId = await categoryOrNull(input.categoryId)
    const m = await q1<{ author_telegram_id: string | null; author_username: string | null; author_name: string }>(
      'select author_telegram_id, author_username, author_name from incoming_messages where id = $1',
      [messageId],
    )
    if (!m) throw new ServiceError('Сообщение не найдено — обновите страницу')
    if (!m.author_telegram_id && !m.author_username) throw new ServiceError('Автор сообщения неизвестен (анонимный админ или канал) — заблокировать некого')
    const username = m.author_username?.toLowerCase() ?? null
    const reason = String(input.reason ?? '').trim().slice(0, 300)
    return tx(async (client) => {
      const existing = await q1(
        `${SELECT} where b.kind = 'block' and b.category_id is not distinct from $1
           and ((b.telegram_id is not null and b.telegram_id = $2) or (b.username is not null and b.username = $3)) limit 1`,
        [categoryId, m.author_telegram_id, username],
        client,
      )
      let entry: AuthorEntry
      if (existing) entry = mapEntry(existing)
      else {
        const row = await q1<{ id: ID }>(
          `insert into blocked_authors (kind, telegram_id, username, name, category_id, reason) values ('block', $1, $2, $3, $4, $5) returning id`,
          [m.author_telegram_id, username, m.author_name, categoryId, reason],
          client,
        )
        entry = mapEntry((await q1(`${SELECT} where b.id = $1`, [row!.id], client))!)
      }
      let dismissed = 0
      if (input.dismissOpen) {
        const res = await q(
          `update applications ap set status = 'dismissed'
           from incoming_messages om
           where om.id = ap.message_id and ap.status = 'new' and ($1::uuid is null or ap.category_id = $1)
             and ((om.author_telegram_id is not null and om.author_telegram_id = $2) or ($3::text is not null and lower(om.author_username) = $3))
           returning ap.id`,
          [categoryId, m.author_telegram_id, username],
          client,
        )
        dismissed = res.length
      }
      return { entry, dismissed }
    })
  },

  async getGlobalStopWords() {
    return stopWordsView()
  },

  async setGlobalStopWords(input) {
    const word = cleanWords(input.word)
    const substring = cleanWords(input.substring).filter((v) => !word.includes(v))
    if (word.length + substring.length > MAX_STOP_WORDS) throw new ServiceError(`Не больше ${MAX_STOP_WORDS} общих стоп-слов`)
    await tx(async (client) => {
      await q('delete from global_stop_words', [], client)
      if (word.length + substring.length) {
        await q(
          `insert into global_stop_words (value, match_mode) select v, m from unnest($1::text[], $2::text[]) as t(v, m) on conflict (value) do nothing`,
          [[...word, ...substring], [...word.map(() => 'word'), ...substring.map(() => 'substring')]],
          client,
        )
      }
    })
    invalidateGlobalStopWords()
    return stopWordsView()
  },
}
