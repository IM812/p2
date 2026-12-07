import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const aiCalls: { stage: string; prompt: string }[] = []
vi.mock('../lib/runtime/ai-runner', async (orig) => ({
  ...(await orig<typeof import('../lib/runtime/ai-runner')>()),
  generateJson: async (_schema: unknown, r: { stage: string; prompt: string }) => {
    aiCalls.push(r)
    return { verdict: 'Фильтр пропускает шум из флудилки.', findings: ['AI № 1 отклонил 2 из 3 прошедших.'], actions: ['Убрать «Флудилка» из категории.'] }
  },
}))

const PORT = 54334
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
  process.env.SESSION_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64')
}, 60_000)

afterAll(async () => {
  const { getPool } = await import('../lib/server/db')
  await getPool().end().catch(() => {})
  await server?.stop()
  await pg?.close()
})

const one = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows[0]

describe('category AI analyst', () => {
  let categoryId = ''

  it('diagnoses the funnel, sources and chat losses', async () => {
    const { serverService } = await import('../lib/server/service')
    const cat = await serverService.createCategory({ name: 'Фонд', slug: 'fund', description: 'Помощь военным' })
    categoryId = cat.id
    const acc = await serverService.createAccount({ displayName: 'воен фонд 1', phone: '+79990000011' })
    await pg.query(`update telegram_accounts set status = 'active', session_encrypted = 'x' where id = $1`, [acc.id])

    const chats: Record<string, string> = {}
    for (const [key, tg] of [['help', '-2001'], ['flood', '-2002']] as const) {
      const r = await one<{ id: string }>(
        `insert into telegram_chats (account_id, telegram_id, title, type, status, category_id) values ($1, $2, $3, 'supergroup', 'active', $4) returning id`,
        [acc.id, tg, key === 'help' ? 'Помощь военным' : 'Флудилка', categoryId],
      )
      chats[key] = r!.id
    }
    const msgs: [string, string, string, boolean, string | null][] = [
      ['help', 'Нужна помощь бойцу', 'application', true, null],
      ['flood', 'Сочи мусор', 'ai1_rejected', true, 'AI № 1: не по теме'],
      ['flood', 'Продаю услуги', 'ai1_rejected', true, 'AI № 1: реклама'],
      ['flood', 'Всем привет', 'filtered_out', false, 'Не найдено ни одного ключевого слова'],
      ['flood', 'Казино бонус', 'filtered_out', false, 'Стоп-слово: казино'],
    ]
    let n = 1
    for (const [chat, text, outcome, passed, reason] of msgs) {
      const m = await one<{ id: string }>(
        `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash) values ($1, $2, $3, $4, $5, md5($5)) returning id`,
        [acc.id, chats[chat], categoryId, n++, text],
      )
      await pg.query(`insert into processing_results (message_id, status, outcome, filter_passed, rejection_reason) values ($1, 'done', $2, $3, $4)`, [
        m!.id,
        outcome,
        passed,
        reason,
      ])
    }
    const junk = await one<{ id: string }>(
      `insert into catalog_chats (link, link_key, username, title) values ('https://t.me/cryptopump', 'u:cryptopump', 'cryptopump', 'Крипто сигналы') returning id`,
    )
    await pg.query(`insert into catalog_assignments (catalog_chat_id, account_id, state, left_at) values ($1, $2, 'kicked', now())`, [junk!.id, acc.id])
    await pg.query(`insert into chat_losses (account_id, title) values ($1, 'Крипто сигналы')`, [acc.id])

    const { buildAgentReport } = await import('../lib/runtime/category-agent')
    const text = await buildAgentReport(categoryId, 'Europe/Moscow')

    expect(text).toContain('Агент-аналитик · Фонд')
    expect(text).toContain('Воронка за 7 дней · пришло 5')
    expect(text).toContain('нет ключевых слов: 1 (20%)')
    expect(text).toContain('стоп-слова: 1 (20%)')
    expect(text).toContain('прошли фильтр: 3 (60%)')
    expect(text).toContain('отклонил AI № 1: 2 (40%)')
    expect(text).toContain('заявок: 1 (20%)')
    expect(text).toContain('Фильтр пропускает шум из флудилки.')
    expect(text).toContain('1. AI № 1 отклонил 2 из 3 прошедших.')
    expect(text).toContain('• Убрать «Флудилка» из категории.')
    expect(text).toContain('Флудилка — 4 / 2 / 0')
    expect(text).toContain('воен фонд 1: −1, исключений 1')
    expect(text).toContain('Каталог: исключены отовсюду 1, мусорных по названию 1')

    expect(aiCalls).toHaveLength(1)
    expect(aiCalls[0].stage).toBe('report_agent')
    const facts = JSON.parse(aiCalls[0].prompt)
    expect(facts.aiRejections.map((r: { reason: string }) => r.reason).sort()).toEqual(['не по теме', 'реклама'])
    expect(facts.catalog.junkExamples).toEqual(['Крипто сигналы'])
  })

  it('stores the analyst switch with the report settings', async () => {
    const { serverService } = await import('../lib/server/service')
    expect((await serverService.getCategoryReport(categoryId)).agentEnabled).toBe(false)
    const saved = await serverService.updateCategoryReport(categoryId, { agentEnabled: true, chatId: '-1001234567' })
    expect(saved.agentEnabled).toBe(true)
    expect((await serverService.getCategoryReport(categoryId)).agentEnabled).toBe(true)
  })
})
