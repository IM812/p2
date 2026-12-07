import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const generateJson = vi.fn()
vi.mock('../lib/runtime/ai-runner', () => ({ generateJson: (...a: unknown[]) => generateJson(...a) }))

const PORT = 54333
let pg: PGlite
let server: PGLiteSocketServer

beforeAll(async () => {
  pg = await PGlite.create()
  const dir = path.join(__dirname, '..', 'db', 'migrations')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(path.join(dir, file), 'utf8'))
  server = new PGLiteSocketServer({ db: pg, port: PORT, host: '127.0.0.1' })
  await server.start()
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`
  process.env.DATABASE_POOL_MAX = '1'
}, 60_000)

afterAll(async () => {
  const { getPool } = await import('../lib/server/db')
  await getPool().end().catch(() => {})
  await server?.stop()
  await pg?.close()
})

describe('blacklist, author limit and global stop words', () => {
  let categoryId = ''
  let accountId = ''
  let chatId = ''

  async function message(telegramId: string | null, username: string | null, n: number) {
    const r = await pg.query<{ id: string }>(
      `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash, author_name, author_telegram_id, author_username)
       values ($1, $2, $3, $4, $5, md5($5), 'Автор', $6, $7) returning id`,
      [accountId, chatId, categoryId, n, `текст ${n}`, telegramId, username],
    )
    return r.rows[0].id
  }

  it('prepares fixtures', async () => {
    const { serverService } = await import('../lib/server/service')
    categoryId = (await serverService.createCategory({ name: 'Стройка', slug: 'build', description: 'Строительство' })).id
    accountId = (await serverService.createAccount({ displayName: 'Акк 1', phone: '+7 900 000-00-01' })).id
    const chat = await pg.query<{ id: string }>(
      `insert into telegram_chats (account_id, telegram_id, title, type, status) values ($1, '-100500', 'Чат', 'supergroup', 'active') returning id`,
      [accountId],
    )
    chatId = chat.rows[0].id
  })

  it('imports ids, @usernames and t.me links, skipping duplicates and garbage', async () => {
    const { serverService } = await import('../lib/server/service')
    const res = await serverService.addAuthorEntries({
      kind: 'block',
      categoryId: null,
      reason: 'перекупщик',
      text: ['12345', '@Reseller', 'https://t.me/Reseller', '12345', 'не автор!!!'].join('\n'),
    })
    expect(res.added).toBe(2)
    expect(res.duplicates).toBeGreaterThanOrEqual(0)
    expect(res.invalid).toEqual(['не автор!!!'])
    const list = await serverService.listAuthorEntries({ kind: 'block', page: 1, pageSize: 50 })
    expect(list.total).toBe(2)
    expect(list.items.map((i) => i.username).filter(Boolean)).toEqual(['reseller'])
  })

  it('blocks by id and by username case-insensitively, counts hits', async () => {
    const { checkAuthor } = await import('../lib/server/lead-guard')
    const byId = await checkAuthor(await message('12345', null, 1), categoryId)
    expect(byId.blocked).toMatch(/чёрном списке.*перекупщик/)
    const byName = await checkAuthor(await message(null, 'RESELLER', 2), categoryId)
    expect(byName.blocked).toBeTruthy()
    const clean = await checkAuthor(await message('777', 'neighbour', 3), categoryId)
    expect(clean.blocked).toBeNull()
    const hits = await pg.query<{ hits: number }>(`select sum(hits)::int as hits from blocked_authors`)
    expect(hits.rows[0].hits).toBe(2)
  })

  it('category-scoped entries do not leak into other categories', async () => {
    const { serverService } = await import('../lib/server/service')
    const { checkAuthor } = await import('../lib/server/lead-guard')
    const other = (await serverService.createCategory({ name: 'Авто', slug: 'cars', description: 'Авто' })).id
    await serverService.addAuthorEntries({ kind: 'block', categoryId: other, reason: '', text: '99999' })
    const id = await message('99999', null, 4)
    expect((await checkAuthor(id, categoryId)).blocked).toBeNull()
    expect((await checkAuthor(id, other)).blocked).toBeTruthy()
  })

  it('counts the author applications of the last 24 hours and honours the exempt list', async () => {
    const { serverService } = await import('../lib/server/service')
    const { checkAuthor } = await import('../lib/server/lead-guard')
    const first = await message('55555', null, 10)
    await pg.query(`insert into applications (message_id, category_id, chat_id, account_id, destination) values ($1, $2, $3, $4, 'private')`, [first, categoryId, chatId, accountId])
    const second = await message('55555', null, 11)
    const before = await checkAuthor(second, categoryId)
    expect(before.applicationsToday).toBe(1)
    expect(before.exempt).toBe(false)
    await serverService.addAuthorEntries({ kind: 'exempt', categoryId: null, reason: '', text: '55555' })
    expect((await checkAuthor(second, categoryId)).exempt).toBe(true)
  })

  it('blockMessageAuthor blocks once and dismisses open applications', async () => {
    const { serverService } = await import('../lib/server/service')
    const id = await message('888', 'spammer', 20)
    await pg.query(`insert into applications (message_id, category_id, chat_id, account_id, destination) values ($1, $2, $3, $4, 'private')`, [id, categoryId, chatId, accountId])
    const a = await serverService.blockMessageAuthor(id, { categoryId: null, reason: 'бот', dismissOpen: true })
    expect(a.dismissed).toBe(1)
    const b = await serverService.blockMessageAuthor(id, { categoryId: null, reason: 'бот', dismissOpen: false })
    expect(b.entry.id).toBe(a.entry.id)
  })

  it('global stop words are normalised and become exclude rules for any category', async () => {
    const { serverService } = await import('../lib/server/service')
    const { globalStopRules } = await import('../lib/server/lead-guard')
    const view = await serverService.setGlobalStopWords({ word: ['+7', ' 89 ', 'Ёлка', '+7'], substring: ['89', 'реклама'] })
    expect(view.word).toEqual(['+7', '89', 'елка'])
    expect(view.substring).toEqual(['реклама'])
    const rules = await globalStopRules(categoryId)
    expect(rules).toHaveLength(2)
    expect(rules.every((r) => r.type === 'exclude_any' && r.categoryId === categoryId)).toBe(true)
  })
})

describe('chat taxonomy and AI tagging', () => {
  it('stores the vocabulary, AI picks only from it and keeps manual tags', async () => {
    const { serverService } = await import('../lib/server/service')
    await pg.query(`insert into catalog_chats (link, link_key, username, title, telegram_id) values
      ('https://t.me/a', 'u:a', 'a', 'Строители Ростова', '-1001'), ('https://t.me/b', 'u:b', 'b', 'Кулинария', '-1002')`)
    const tax = await serverService.setChatTaxonomy({ tags: ['Строительство', 'Кулинария'], regions: ['Ростов', 'Москва'] })
    expect(tax.tags.map((t) => t.name).sort()).toEqual(['Кулинария', 'Строительство'])
    const rows = (await pg.query<{ id: string; username: string }>('select id, username from catalog_chats order by username')).rows

    const manualTag = tax.tags.find((t) => t.name === 'Кулинария')!.id
    await serverService.setCatalogChatTags(rows[1].id, { tagIds: [manualTag], regionId: null })

    generateJson.mockResolvedValueOnce({
      chats: [
        { n: 1, tags: ['строительство', 'Выдуманный тег'], region: 'ростов' },
        { n: 2, tags: [], region: 'Марс' },
      ],
    })
    const res = await serverService.tagCatalogChats({ onlyUntagged: false, limit: 50 })
    expect(res).toMatchObject({ tagged: 2, failed: 0 })

    const a = await pg.query<{ name: string; source: string }>(
      `select t.name, x.source from catalog_chat_tags x join chat_tags t on t.id = x.tag_id where x.catalog_chat_id = $1`,
      [rows[0].id],
    )
    expect(a.rows).toEqual([{ name: 'Строительство', source: 'ai' }])
    const region = await pg.query<{ name: string | null }>(
      `select r.name from catalog_chats c left join chat_regions r on r.id = c.region_id where c.id = $1`,
      [rows[0].id],
    )
    expect(region.rows[0].name).toBe('Ростов')
    const manual = await pg.query(`select 1 from catalog_chat_tags where catalog_chat_id = $1 and source = 'manual'`, [rows[1].id])
    expect(manual.rows).toHaveLength(1)
  })

  it('records the AI error on the chats instead of losing it', async () => {
    const { serverService } = await import('../lib/server/service')
    generateJson.mockRejectedValueOnce(new Error('gateway down'))
    const res = await serverService.tagCatalogChats({ onlyUntagged: false, limit: 50 })
    expect(res.failed).toBeGreaterThan(0)
    const bad = await pg.query(`select 1 from catalog_chats where tag_error like '%gateway down%'`)
    expect(bad.rows.length).toBeGreaterThan(0)
  })
})

describe('provocateur and answerer scenarios', () => {
  it('validates, plans without duplicates, lists and cancels tasks', async () => {
    const { serverService } = await import('../lib/server/service')
    const a = (await serverService.createAccount({ displayName: 'Провокатор', phone: '+7 900 000-00-02' })).id
    const b = (await serverService.createAccount({ displayName: 'Отвечающий', phone: '+7 900 000-00-03' })).id
    const base = { name: 'Сценарий', categoryId: null, brief: 'Спросить про ремонт ванной, ответить рекомендацией нашей бригады', askerAccountIds: [a], answererAccountIds: [b], answerDelayMin: 3, answerDelayMax: 10, chatCooldownDays: 14, dailyLimit: 20, model: '', enabled: true }

    await expect(serverService.saveProvocationScenario(null, { ...base, answererAccountIds: [a] })).rejects.toMatchObject({ field: 'answererAccountIds' })
    await expect(serverService.saveProvocationScenario(null, { ...base, answerDelayMin: 10, answerDelayMax: 3 })).rejects.toMatchObject({ field: 'answerDelayMax' })
    await expect(serverService.saveProvocationScenario(null, { ...base, brief: 'коротко' })).rejects.toMatchObject({ field: 'brief' })

    const scenario = await serverService.saveProvocationScenario(null, base)
    const chats = (await pg.query<{ id: string }>('select id from catalog_chats')).rows.map((r) => r.id)
    const plan = await serverService.planProvocations(scenario.id, { catalogChatIds: chats, spreadHours: 4 })
    expect(plan.created).toBe(chats.length)
    const again = await serverService.planProvocations(scenario.id, { catalogChatIds: chats, spreadHours: 4 })
    expect(again.created).toBe(0)
    expect(again.skipped).toHaveLength(chats.length)

    const list = await serverService.listProvocations({ scenarioId: scenario.id, page: 1, pageSize: 25 })
    expect(list.total).toBe(chats.length)
    await serverService.cancelProvocation(list.items[0].id)
    await expect(serverService.cancelProvocation(list.items[0].id)).rejects.toThrow(/нельзя отменить/)
  })
})

describe('multi-step dialogs', () => {
  it('setConversationMode rejects bad modes and reports a missing conversation', async () => {
    const { serverService } = await import('../lib/server/service')
    await expect(serverService.setConversationMode('00000000-0000-4000-8000-000000000000', 'done' as never)).rejects.toThrow(/Недопустимый режим/)
    await expect(serverService.setConversationMode('00000000-0000-4000-8000-000000000000', 'handoff')).rejects.toThrow(/не найдена/)
  })

  it('dialog decisions stop on a refusal and hand off at the turn limit without calling the AI', async () => {
    const { decideDialog } = await import('../lib/runtime/dialog')
    const { normalizeDialog, normalizeReplyRules } = await import('../lib/category-settings')
    generateJson.mockClear()
    const dialog = normalizeDialog({ enabled: true, maxTurns: 2, handoffContact: '@colleague', handoffMessage: 'Передаю: {contact}', stopMessage: 'Хорошо, не буду беспокоить' })
    const rules = normalizeReplyRules({ stopWords: ['Уже нашли'] })
    const ctx = { conversationId: 'c', applicationId: 'a', accountId: 'x', peerTelegramId: '1', peerAccessHash: '2', mode: 'auto' as const, aiTurns: 0, categoryId: 'k', categoryName: 'Стройка', replyModel: '', dialog, rules, leadText: 'нужен ремонт', authorName: 'Иван', chatTitle: 'Чат' }
    const byWord = await decideDialog(ctx, [{ direction: 'in', text: 'Спасибо, мы уже нашли мастера!' }])
    expect(byWord.action).toBe('stop')
    expect(byWord.reason).toContain('уже нашли')
    const stop = await decideDialog(ctx, [{ direction: 'in', text: 'Не пишите мне больше' }])
    expect(stop).toMatchObject({ action: 'stop', text: 'Хорошо, не буду беспокоить' })
    const limit = await decideDialog({ ...ctx, aiTurns: 2 }, [{ direction: 'in', text: 'а сколько стоит?' }])
    expect(limit).toMatchObject({ action: 'handoff', text: 'Передаю: @colleague' })
    expect(generateJson).not.toHaveBeenCalled()
  })
})
