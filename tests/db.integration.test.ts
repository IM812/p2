import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

// Real PostgreSQL (PGlite/WASM) over the wire protocol: the production `pg` driver, migration and SQL run unchanged.
const PORT = 54329
let pg: PGlite
let server: PGLiteSocketServer

beforeAll(async () => {
  pg = await PGlite.create()
  const migrationsDir = path.join(__dirname, '..', 'db', 'migrations')
for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
  await pg.exec(readFileSync(path.join(migrationsDir, file), 'utf8'))
}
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

const ai = {
  qualify: vi.fn(async () => ({ output: { relevant: true, confidence: 0.92, reason: 'Ищет мастера' }, latencyMs: 3, usage: { inputTokens: 1, outputTokens: 1 } })),
  route: vi.fn(async () => ({ output: { destination: 'private' as const, reason: 'Просит в ЛС' }, latencyMs: 3, usage: { inputTokens: 1, outputTokens: 1 } })),
}

describe('PostgreSQL backend end-to-end', () => {
  let categoryId = ''
  let accountId = ''
  let chatId = ''
  let messageId = ''

  it('creates a category with both prompts and a filter rule', async () => {
    const { serverService } = await import('../lib/server/service')
    const cat = await serverService.createCategory({ name: 'Ремонт', slug: 'repair', description: 'Заказы на ремонт' })
    categoryId = cat.id
    await serverService.updateCategory(cat.id, { status: 'active' })
    await serverService.createRule({ name: 'Ключевые', categoryId, chatId: null, type: 'include_any', matchMode: 'word', values: ['мастер', 'ремонт'], priority: 1, active: true })
    const prompts = await serverService.listPrompts(categoryId)
    expect(prompts.map((p) => p.stage).sort()).toEqual(['qualification', 'routing'])
    await expect(serverService.createCategory({ name: 'X', slug: 'repair', description: '' })).rejects.toThrow(/уже существует/)
  })

  it('creating an account queues a real send_code command for the worker and never exposes the phone', async () => {
    const { serverService } = await import('../lib/server/service')
    const acc = await serverService.createAccount({ displayName: 'Основной', phone: '+7 999 123-45-67' })
    accountId = acc.id
    expect(acc.status).toBe('connecting')
    expect(acc.hasSession).toBe(false)
    expect(acc.phoneMasked).toBe('+7 9•• ••• •• 67')
    const cmds = await pg.query<{ type: string }>(`select type from worker_commands where account_id = $1`, [accountId])
    expect(cmds.rows.map((r) => r.type)).toEqual(['send_code'])
    await expect(serverService.submitAuthCode(accountId, '12345')).rejects.toThrow(/не ожидает код/)
    await expect(serverService.createAccount({ displayName: 'Дубль', phone: '+79991234567' })).rejects.toThrow(/уже добавлен/)
  })

  it('stores the account proxy, hides its secret from the API and queues a reconnect when it changes', async () => {
  const { serverService } = await import('../lib/server/service')
  const secret = 'fedcba9876543210fedcba9876543210'
  await expect(serverService.updateAccount(accountId, { proxyUrl: `tg://proxy?server=h&port=443&secret=ee${secret}` })).rejects.toMatchObject({ field: 'proxyUrl' })
  const updated = await serverService.updateAccount(accountId, { proxyUrl: `tg://proxy?server=5.6.7.8&port=443&secret=${secret}` })
  expect(updated.proxy).toBe('MTProxy · 5.6.7.8:443')
  expect(JSON.stringify(await serverService.listAccounts())).not.toContain(secret)
  const stored = await pg.query<{ proxy_url: string }>('select proxy_url from telegram_accounts where id = $1', [accountId])
  expect(stored.rows[0].proxy_url).toContain(secret)
  const cmds = await pg.query<{ type: string }>(`select type from worker_commands where account_id = $1 order by created_at`, [accountId])
  expect(cmds.rows.map((r) => r.type)).toEqual(['send_code', 'reload'])
  expect((await serverService.updateAccount(accountId, { proxyUrl: null })).proxy).toBeNull()
  })

  it('refuses to start monitoring until the account is authorized, then enables it', async () => {
    const { serverService } = await import('../lib/server/service')
    const chat = await pg.query<{ id: string }>(
      `insert into telegram_chats (account_id, telegram_id, title, type) values ($1, '-1001', 'Ремонт Москва', 'supergroup') returning id`,
      [accountId],
    )
    chatId = chat.rows[0].id
    await serverService.bulkUpdateChats([chatId], { categoryId })
    expect((await serverService.bulkUpdateChats([chatId], { status: 'active' })).skipped).toBe(1)

    await pg.query(`update telegram_accounts set status = 'active', session_encrypted = 'v1.x.y.z' where id = $1`, [accountId])
    expect(await serverService.bulkUpdateChats([chatId], { status: 'active' })).toEqual({ updated: 1, skipped: 0 })
    expect((await serverService.getChat(chatId)).status).toBe('active')
  })

  it('processes a stored message through both AI stages into exactly one application', async () => {
    const { sqlPipelineStore } = await import('../lib/server/pipeline-store')
    const { processMessage } = await import('../lib/pipeline/process')
    const { textHash } = await import('../lib/pipeline/text')
    const text = 'Нужен мастер для ремонта ванной, пишите в личку'
    const ins = await pg.query<{ id: string }>(
      `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash, author_name)
       values ($1, $2, $3, 777, $4, $5, 'Иван') returning id`,
      [accountId, chatId, categoryId, text, textHash(text)],
    )
    messageId = ins.rows[0].id
    await pg.query('insert into processing_results (message_id) values ($1)', [messageId])

    const dup = await pg.query(
      `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash)
       values ($1, $2, $3, 777, 'x', 'x') on conflict (chat_id, telegram_message_id, category_id) do nothing returning id`,
      [accountId, chatId, categoryId],
    )
    expect(dup.rows).toHaveLength(0)

    const res = await processMessage(messageId, sqlPipelineStore, ai)
    expect(res).toMatchObject({ kind: 'done', outcome: 'application' })

    await pg.query(`update processing_results set status = 'processing' where message_id = $1`, [messageId])
    const again = await processMessage(messageId, sqlPipelineStore, ai)
    expect(again).toMatchObject({ outcome: 'application' })
    const apps = await pg.query('select * from applications where message_id = $1', [messageId])
    expect(apps.rows).toHaveLength(1)
    expect(ai.qualify).toHaveBeenCalledTimes(1)
    expect(ai.route).toHaveBeenCalledTimes(1)
  })

  it('exposes the application, its stage history and real statistics through the API', async () => {
    const { serverService } = await import('../lib/server/service')
    const page = await serverService.listMessages({ onlyApplications: true })
    expect(page.total).toBe(1)
    const m = page.items[0]
    expect(m.message.result).toMatchObject({ outcome: 'application', ai1: { relevant: true, confidence: 0.92 }, ai2: { destination: 'private' } })
    expect(m.message.result.filterMatches.map((f) => f.value)).toContain('мастер')
    expect(m.application?.destination).toBe('private')

    const overview = await serverService.getOverview('today')
    expect(overview.funnel).toMatchObject({ received: 1, passedFilter: 1, passedAi1: 1, applications: 1, errors: 0 })
    expect(overview.series.reduce((n, p) => n + p.received, 0)).toBe(1)
    expect(overview.recentApplications).toHaveLength(1)

    const events = await serverService.listEvents({ type: 'application_created' })
    expect(events.total).toBe(1)

    const status = await serverService.setApplicationStatus(m.application!.id, 'in_progress')
    expect(status.status).toBe('in_progress')
  })

  it('applies rule and prompt changes to subsequent messages without code changes', async () => {
    const { serverService } = await import('../lib/server/service')
    const [qual] = (await serverService.listPrompts(categoryId)).filter((p) => p.stage === 'qualification')
    const saved = await serverService.savePromptVersion(qual.id, { systemPrompt: 'Новая инструкция', model: qual.model, temperature: 0.2, minConfidence: 0.95, note: 'строже' })
    expect(saved.currentVersion).toBe(2)
    expect(saved.versions).toHaveLength(2)

    const { sqlPipelineStore } = await import('../lib/server/pipeline-store')
    const ctx = await sqlPipelineStore.loadContext(messageId)
    expect(ctx?.prompts.find((p) => p.stage === 'qualification')).toMatchObject({ systemPrompt: 'Новая инструкция', minConfidence: 0.95 })
  })

  it('keeps data after the application restarts its connection pool', async () => {
    const db = await import('../lib/server/db')
    await db.getPool().end()
    delete (globalThis as { __tgPool?: unknown }).__tgPool
    // PGlite's socket server serves one connection at a time and releases it asynchronously.
    await new Promise((r) => setTimeout(r, 500))
    const { serverService } = await import('../lib/server/service')
    expect((await serverService.listMessages({})).total).toBe(1)
    expect((await serverService.listAccounts())[0].displayName).toBe('Основной')
  })

  it('validates settings and deleting a category detaches its chats', async () => {
    const { serverService } = await import('../lib/server/service')
    await expect(serverService.updateSettings({ processingConcurrency: 99 })).rejects.toThrow(/от 1 до 32/)
    expect((await serverService.updateSettings({ processingConcurrency: 6 })).processingConcurrency).toBe(6)
    const res = await serverService.deleteCategory(categoryId)
    expect(res).toEqual({ unassignedChats: 1, removedRules: 1 })
    expect((await serverService.getChat(chatId)).status).toBe('pending')
  })

  it('reports worker presence from heartbeats', async () => {
    const { serverService } = await import('../lib/server/service')
    expect((await serverService.getSystemStatus()).workers).toHaveLength(0)
    await pg.query(`insert into worker_heartbeats (worker_id, started_at, last_seen_at, info) values ('vps-1', now(), now(), '{"aiConfigured":true,"telegramConfigured":true,"connectedAccounts":1}')`)
    const s = await serverService.getSystemStatus()
    expect(s.workers[0]).toMatchObject({ workerId: 'vps-1', online: true, connectedAccounts: 1 })
  })
})
