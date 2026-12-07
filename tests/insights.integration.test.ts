import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const PORT = 54331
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
  process.env.LOLZ_API_TOKEN = 'test-token-0123456789-abcdefghij'
}, 60_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  const { getPool } = await import('../lib/server/db')
  await getPool().end().catch(() => {})
  await server?.stop()
  await pg?.close()
})

const one = async <T,>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows[0]

describe('admin tools', () => {
  let categoryId = ''
  let accountId = ''
  const chats: Record<string, string> = {}

  it('seeds a category, an active account, chats and processed messages', async () => {
    const { serverService } = await import('../lib/server/service')
    const cat = await serverService.createCategory({ name: 'Фонд', slug: 'fund', description: 'Помощь фонду' })
    categoryId = cat.id
    await serverService.updateCategory(cat.id, { status: 'active' })
    await serverService.createRule({ name: 'Ключевые слова', categoryId, chatId: null, type: 'include_any', matchMode: 'substring', values: ['помощь'], priority: 1, active: true })
    const acc = await serverService.createAccount({ displayName: 'Читатель', phone: '+79990000001' })
    accountId = acc.id
    await pg.query(`update telegram_accounts set status = 'active', session_encrypted = 'x' where id = $1`, [accountId])
    await pg.query(`delete from worker_commands`)

    for (const [key, tg] of [['good', '-1001'], ['noise', '-1002'], ['silent', '-1003']] as const) {
      const r = await one<{ id: string }>(
        `insert into telegram_chats (account_id, telegram_id, title, type, status) values ($1, $2, $3, 'supergroup', 'active') returning id`,
        [accountId, tg, `Чат ${key}`],
      )
      chats[key] = r!.id
    }
    const msgs: [string, string, boolean, boolean][] = [
      ['good', 'Нужна помощь с переездом', true, true],
      ['good', 'Ищу помощь юриста', true, false],
      ['noise', 'Продам гараж', false, false],
      ['noise', 'Сбор на помощь фронту, реклама', true, false],
      ['noise', 'Всем привет', false, false],
    ]
    let n = 1
    for (const [chat, text, passed, app] of msgs) {
      const m = await one<{ id: string }>(
        `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash) values ($1, $2, $3, $4, $5, md5($5)) returning id`,
        [accountId, chats[chat], categoryId, n++, text],
      )
      await pg.query(`insert into processing_results (message_id, status, outcome, filter_passed) values ($1, 'done', $2, $3)`, [
        m!.id,
        app ? 'application' : passed ? 'ai1_rejected' : 'filtered_out',
        passed,
      ])
      if (app) {
        await pg.query(`insert into applications (message_id, category_id, chat_id, account_id, destination) values ($1, $2, $3, $4, 'private')`, [
          m!.id,
          categoryId,
          chats[chat],
          accountId,
        ])
      }
    }
  })

  it('dry-runs unsaved keyword lists against real messages', async () => {
    const { serverService } = await import('../lib/server/service')
    const rule = await one<{ id: string }>(`select id from filter_rules where category_id = $1`, [categoryId])
    const r = await serverService.previewFilters(categoryId, [
      { ruleId: rule!.id, type: 'include_any', values: ['помощь', 'гараж'] },
      { ruleId: null, type: 'exclude_any', values: ['реклама'] },
    ])
    expect(r.scanned).toBe(5)
    expect(r.savedPassed).toBe(3)
    expect(r.draftPassed).toBe(3)
    expect(r.gainedCount).toBe(1)
    expect(r.gained[0].text).toBe('Продам гараж')
    expect(r.lostCount).toBe(1)
    expect(r.lost[0].reason).toMatch(/Стоп-слово «реклама»/)
    expect(r.stopWordHits).toEqual([{ value: 'реклама', count: 1 }])
    await expect(serverService.previewFilters(categoryId, [{ ruleId: null, type: 'bogus' as never, values: [] }])).rejects.toThrow(/тип/)
  })

  it('reports audience quality per chat; every category keeps hearing every chat', async () => {
    const { serverService } = await import('../lib/server/service')
    const { resolveMonitoredChat } = await import('../lib/runtime/tg-chats')
    const r = await serverService.getAudienceReport(categoryId, 7)
    const byTitle = Object.fromEntries(r.chats.map((c) => [c.title, c]))
    expect(byTitle['Чат good']).toMatchObject({ received: 2, passedFilter: 2, applications: 1 })
    expect(byTitle['Чат noise']).toMatchObject({ received: 3, passedFilter: 1, applications: 0 })
    expect(byTitle['Чат silent']).toMatchObject({ received: 0, applications: 0 })
    expect(r.totals).toMatchObject({ chats: 3, silent: 1, applications: 1 })

    expect((await resolveMonitoredChat(accountId, '-1002'))?.categoryIds).toEqual([categoryId])
    await expect(serverService.setChatExcluded(categoryId, ['-1002'], true)).rejects.toThrow(/все чаты/)
    // Legacy unbinding rows and a "selected chats" scope no longer cut a category off.
    await pg.query(`insert into category_chat_exclusions (category_id, telegram_id, title) values ($1, '-1002', 'old')`, [categoryId])
    await pg.query(`update categories set chat_scope = 'selected' where id = $1`, [categoryId])
    expect((await resolveMonitoredChat(accountId, '-1002'))?.categoryIds).toEqual([categoryId])
    expect((await serverService.getAudienceReport(categoryId, 7)).totals).toMatchObject({ chats: 3, excluded: 0 })
    expect(await serverService.setChatExcluded(categoryId, ['-1002'], false)).toEqual({ changed: 1 })
    await pg.query(`update categories set chat_scope = 'all' where id = $1`, [categoryId])
    await expect(serverService.updateCategory(categoryId, { chatScope: 'selected' })).rejects.toThrow(/все чаты/)
    await expect(serverService.setChatExcluded(categoryId, ["1; drop table x"], false)).rejects.toThrow(/Не выбраны/)
  })

  it('finds pasted links the catalog or the accounts already have', async () => {
    const { serverService } = await import('../lib/server/service')
    await pg.query(
      `insert into catalog_chats (link, link_key, username, title, category_id) values ('https://t.me/Rent_Msk', 'u:rent_msk', 'Rent_Msk', 'Аренда', $1)`,
      [categoryId],
    )
    await pg.query(`update telegram_chats set username = 'Good_Chat' where id = $1`, [chats.good])
    const found = await serverService.getCatalogLinkMatches(['@RENT_MSK', 'https://t.me/good_chat', '@brand_new', 'мусор'])
    const byKey = Object.fromEntries(found.map((m) => [m.key, m]))
    expect(found).toHaveLength(2)
    expect(byKey['u:rent_msk']).toMatchObject({ source: 'catalog', title: 'Аренда', categoryName: 'Фонд', joinedAccounts: 0 })
    expect(byKey['u:good_chat']).toMatchObject({ source: 'accounts', title: 'Чат good', joinedAccounts: 1 })
    expect(await serverService.getCatalogLinkMatches([])).toEqual([])
  })

  it('breaks AI calls down by category with cost per application', async () => {
    const { serverService } = await import('../lib/server/service')
    await pg.query(
      `insert into ai_calls (stage, model, category_id, cached, input_tokens, output_tokens) values
       ('qualification', 'm', $1, false, 100, 10), ('routing', 'm', $1, false, 50, 5), ('qualification', 'm', $1, true, null, null), ('test', 'm', null, false, 20, 2)`,
      [categoryId],
    )
    const r = await serverService.getAiCostReport(30)
    const fund = r.categories.find((c) => c.categoryId === categoryId)!
    expect(fund).toMatchObject({ calls: 3, tokens: 165, applications: 1 })
    expect(r.categories.find((c) => c.categoryId === null)?.tokens).toBe(22)
    expect(r.total.applications).toBe(1)
  })

  it('collects account health, incidents and queues @SpamBot checks', async () => {
    const { serverService } = await import('../lib/server/service')
    const { scheduleSpamChecks, parseSpamBotReply } = await import('../lib/runtime/tg-tools')
    await pg.query(
      `insert into system_events (level, type, account_id, summary) values
       ('warning', 'telegram_api_error', $1, 'Вступление: FLOOD_WAIT_120'), ('error', 'account_disconnected', $1, 'USER_DEACTIVATED_BAN')`,
      [accountId],
    )
    await pg.query(`insert into chat_losses (account_id, title) values ($1, 'Старый чат')`, [accountId])
    const h = (await serverService.getAccountHealth()).accounts.find((a) => a.accountId === accountId)!
    expect(h).toMatchObject({ floods7d: 1, errors7d: 1, chatLosses7d: 1, spam: null, spamCheckQueued: false })
    const kinds = (await serverService.listAccountIncidents(accountId)).map((i) => i.kind).sort()
    expect(kinds).toEqual(['ban', 'flood', 'kick'])

    expect(await scheduleSpamChecks()).toBe(1)
    expect(await scheduleSpamChecks()).toBe(0)
    await expect(serverService.checkSpamBot([accountId])).rejects.toThrow(/уже в очереди/)
    expect((await serverService.getAccountHealth()).accounts[0].spamCheckQueued).toBe(true)

    expect(parseSpamBotReply('Good news, no limits are currently applied to your account. You’re free as a bird!').status).toBe('clean')
    expect(parseSpamBotReply('Ваш аккаунт свободен от каких-либо ограничений.').status).toBe('clean')
    const en = parseSpamBotReply('Unfortunately, your account is now limited. ... will be automatically released on 25 Apr 2026, 12:47 UTC.')
    expect(en.status).toBe('limited')
    expect(en.limitedUntil?.toISOString()).toBe('2026-04-25T12:47:00.000Z')
    const ru = parseSpamBotReply('К сожалению, ваш аккаунт ограничен. Ограничения будут автоматически сняты 3 мая 2026, 10:00.')
    expect(ru.status).toBe('limited')
    expect(ru.limitedUntil?.toISOString()).toBe('2026-05-03T10:00:00.000Z')
    expect(parseSpamBotReply('').status).toBe('unknown')
  })

  it('queues a Telegram chat search for a worker account', async () => {
    const { serverService } = await import('../lib/server/service')
    const s = await serverService.startChatSearch({ query: 'помощь фонду', source: 'telegram' })
    expect(s.status).toBe('pending')
    const cmd = await one<{ type: string; payload: { searchId: string } }>(`select type, payload from worker_commands where type = 'search_chats'`)
    expect(cmd?.payload.searchId).toBe(s.id)
    await pg.query(`insert into catalog_chats (link, link_key, username) values ('https://t.me/known', 'u:known', 'known')`)
    await pg.query(`update chat_searches set status = 'done', results = $2::jsonb where id = $1`, [
      s.id,
      JSON.stringify([
        { title: 'Канал', username: 'chan', link: 'https://t.me/chan', members: 900, kind: 'channel', about: '', inCatalog: false },
        { title: 'Известный', username: 'Known', link: 'https://t.me/Known', members: 50, kind: 'group', about: '', inCatalog: false },
      ]),
    ])
    const done = await serverService.getChatSearch(s.id)
    expect(done.results.map((r) => [r.username, r.inCatalog])).toEqual([
      ['Known', true],
      ['chan', false],
    ])
    await expect(serverService.startChatSearch({ query: 'x', source: 'telegram' })).rejects.toThrow(/от 2 до 200/)
  })

  it('buys only allowed origins, never twice, within the daily limit, and feeds the Lolz login code', async () => {
    const { serverService } = await import('../lib/server/service')
    const items: Record<number, Record<string, unknown>> = {
      11: { item_id: 11, title: 'Брут', price: 50, item_origin: 'brute' },
      12: { item_id: 12, title: 'Авторег RU', price: 80, item_origin: 'autoreg' },
      13: { item_id: 13, title: 'Дорогой', price: 5000, item_origin: 'personal' },
    }
    const fetchMock = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input))
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
      const id = Number(url.pathname.split('/')[1])
      if (url.pathname.endsWith('/fast-buy') && init?.method === 'POST') {
        return json({ status: 'ok', item: { ...items[id], loginData: { login: '+79995550012', password: 'cloud-pass' } } })
      }
      if (url.pathname.endsWith('/telegram-login-code')) return json({ codes: [{ code: '54321', date: Math.floor(Date.now() / 1000) }] })
      if (items[id]) return json({ item: items[id] })
      return json({ errors: ['not found'] }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(serverService.buyLolzAccount({ itemId: 11, price: 50, categoryId })).rejects.toThrow(/не разрешено/)
    await expect(serverService.buyLolzAccount({ itemId: 13, price: 5000, categoryId })).rejects.toThrow(/Дневной лимит/)
    await expect(serverService.buyLolzAccount({ itemId: 12, price: 60, categoryId })).rejects.toThrow(/выросла/)
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('fast-buy'))).toBe(false)

    const p = await serverService.buyLolzAccount({ itemId: 12, price: 80, categoryId })
    expect(p.state).toBe('code_wait')
    expect(p.phoneMasked).toBe('+799•••12')
    const acc = await one<{ status: string; work_category_id: string }>(`select status, work_category_id from telegram_accounts where id = $1`, [p.accountId])
    expect(acc?.work_category_id).toBe(categoryId)
    await expect(serverService.buyLolzAccount({ itemId: 12, price: 80, categoryId })).rejects.toThrow(/уже покупался/)

    // The worker sent the code request: Telegram now waits for the code that Lolz reads from the seller's session.
    await pg.query(`update telegram_accounts set status = 'code_required' where id = $1`, [p.accountId])
    await serverService.advanceLolzPurchase(p.id)
    const signIn = await one<{ payload: { code: string } }>(`select payload from worker_commands where type = 'sign_in' and account_id = $1`, [p.accountId])
    expect(signIn?.payload.code).toBe('54321')
    await serverService.advanceLolzPurchase(p.id)
    expect((await pg.query(`select 1 from worker_commands where type = 'sign_in' and account_id = $1`, [p.accountId])).rows).toHaveLength(1)

    await pg.query(`update telegram_accounts set status = 'password_required', last_error = null where id = $1`, [p.accountId])
    expect((await serverService.advanceLolzPurchase(p.id)).state).toBe('password_wait')
    const pass = await one<{ payload: { password: string } }>(`select payload from worker_commands where type = 'check_password' and account_id = $1`, [p.accountId])
    expect(pass?.payload.password).toBe('cloud-pass')

    await pg.query(`update telegram_accounts set status = 'active' where id = $1`, [p.accountId])
    expect((await serverService.advanceLolzPurchase(p.id)).state).toBe('done')
    const stored = await one<{ password_encrypted: string }>(`select password_encrypted from lolz_purchases where id = $1`, [p.id])
    expect(stored?.password_encrypted).not.toContain('cloud-pass')
  })
})
