import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const PORT = 54341
const LEGACY_ID = '00000000-0000-4000-8000-000000000001'
let pg: PGlite
let server: PGLiteSocketServer
let accountA = ''
let accountB = ''
let legacyChannel = ''

beforeAll(async () => {
  pg = await PGlite.create()
  const dir = path.join(__dirname, '..', 'db', 'migrations')
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
  // Data as it looked with the single settings row, then the projects migration on top of it.
  for (const file of files.filter((f) => f < '041')) await pg.exec(readFileSync(path.join(dir, file), 'utf8'))
  const acc = await pg.query<{ id: string }>(
    `insert into telegram_accounts (display_name, phone, phone_masked, status, session_encrypted)
     values ('A', '+70000000001', '+7…01', 'active', 'x'), ('B', '+70000000002', '+7…02', 'active', 'x') returning id`,
  )
  ;[accountA, accountB] = acc.rows.map((r) => r.id)
  await pg.query(`update neurocomment_settings set enabled = true, mode = 'auto', min_post_length = 25 where id = 1`)
  await pg.query('insert into neurocomment_accounts (account_id) values ($1)', [accountA])
  legacyChannel = (await pg.query<{ id: string }>(`insert into neurocomment_channels (link, title) values ('https://t.me/oldchannel', 'Old') returning id`)).rows[0].id
  const comment = await pg.query<{ id: string }>(
    `insert into neurocomment_comments (channel_id, post_id, post_text, status) values ($1, 1, 'пост', 'awaiting_approval') returning id`,
    [legacyChannel],
  )
  await pg.query(`insert into neurocomment_events (comment_id, stage, message) values ($1, 'scan', 'найден'), (null, 'system', 'включён')`, [comment.rows[0].id])
  for (const file of files.filter((f) => f >= '041')) await pg.exec(readFileSync(path.join(dir, file), 'utf8'))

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

describe('neurocommenting projects', () => {
  it('moves the single settings row, its accounts, channels and log into the first project', async () => {
    const { serverService } = await import('../lib/server/service')
    const list = await serverService.listNeurocommentCampaigns()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: LEGACY_ID, name: 'Основной проект', enabled: true, mode: 'auto', accounts: 1, channels: 1, awaitingApproval: 1 })

    const view = await serverService.getNeurocomment(LEGACY_ID)
    expect(view.settings.minPostLength).toBe(25)
    expect(view.accountIds).toEqual([accountA])
    expect(view.channels.map((c) => c.id)).toEqual([legacyChannel])

    const orphanEvents = await pg.query(`select 1 from neurocomment_events where campaign_id is null`)
    expect(orphanEvents.rows).toHaveLength(0)
  })

  it('creates a category project prefilled from the category and keeps everything separate', async () => {
    const { serverService } = await import('../lib/server/service')
    const cat = await serverService.createCategory({ name: 'Лыжи', slug: 'ski', description: 'Горнолыжный прокат' })
    const ski = await serverService.createNeurocommentCampaign({ name: 'Лыжи', categoryId: cat.id })
    expect(ski).toMatchObject({ categoryId: cat.id, categoryName: 'Лыжи', enabled: false, channels: 0, accounts: 0 })

    const view = await serverService.getNeurocomment(ski.id)
    expect(view.campaign).toMatchObject({ categoryId: cat.id, categoryName: 'Лыжи' })
    expect(view.settings.profile.project.description).toBe('Горнолыжный прокат')

    // The same channel may be watched by two projects; inside one project it is deduplicated.
    expect((await serverService.addNeurocommentChannels(ski.id, ['https://t.me/oldchannel', 't.me/newchannel'])).added).toBe(2)
    expect((await serverService.addNeurocommentChannels(ski.id, ['@newchannel'])).added).toBe(0)
    await serverService.updateNeurocomment(ski.id, { accountIds: [accountA, accountB], minPostLength: 10 })

    const skiView = await serverService.getNeurocomment(ski.id)
    const legacyView = await serverService.getNeurocomment(LEGACY_ID)
    expect(skiView.channels).toHaveLength(2)
    expect(skiView.accountIds.sort()).toEqual([accountA, accountB].sort())
    expect(skiView.stats.awaitingApproval).toBe(0)
    expect(legacyView.channels).toHaveLength(1)
    expect(legacyView.accountIds).toEqual([accountA])
    expect(legacyView.settings.minPostLength).toBe(25)

    const legacyQueue = await serverService.listNeurocomments({ campaignId: LEGACY_ID })
    const skiQueue = await serverService.listNeurocomments({ campaignId: ski.id })
    expect(legacyQueue.total).toBe(1)
    expect(skiQueue.total).toBe(0)

    const today = new Date().toISOString().slice(0, 10)
    const stats = await serverService.getNeurocommentStats({ campaignId: ski.id, from: today, to: today })
    expect(stats.bySource).toHaveLength(2)
    expect(stats.events.every((e) => !e.message.includes('найден'))).toBe(true)

    await expect(serverService.createNeurocommentCampaign({ name: 'Ещё', categoryId: cat.id })).rejects.toThrow(/уже привязан/)
    await expect(serverService.updateNeurocomment(LEGACY_ID, { categoryId: cat.id })).rejects.toThrow(/уже привязан/)
  })

  it('copies settings and accounts but not channels, and deletes a project with its data', async () => {
    const { serverService } = await import('../lib/server/service')
    const copy = await serverService.createNeurocommentCampaign({ name: 'Копия', copyFrom: LEGACY_ID })
    const view = await serverService.getNeurocomment(copy.id)
    expect(view.settings).toMatchObject({ mode: 'auto', minPostLength: 25, enabled: false })
    expect(view.accountIds).toEqual([accountA])
    expect(view.channels).toHaveLength(0)

    await serverService.deleteNeurocommentCampaign(LEGACY_ID)
    expect((await pg.query('select 1 from neurocomment_channels where id = $1', [legacyChannel])).rows).toHaveLength(0)
    expect((await pg.query(`select 1 from neurocomment_comments`)).rows).toHaveLength(0)
    expect((await serverService.listNeurocommentCampaigns()).map((c) => c.name).sort()).toEqual(['Копия', 'Лыжи'])
  })

  it('runs only enabled projects and only their own accounts', async () => {
    const { loadEnabledCampaigns } = await import('../lib/runtime/neurocomment-pipeline')
    const { serverService } = await import('../lib/server/service')
    expect(await loadEnabledCampaigns()).toHaveLength(0)
    const [ski] = (await serverService.listNeurocommentCampaigns()).filter((c) => c.name === 'Лыжи')
    await serverService.updateNeurocomment(ski.id, { enabled: true })
    const enabled = await loadEnabledCampaigns()
    expect(enabled.map((c) => c.campaignId)).toEqual([ski.id])
    expect(enabled[0].minPostLength).toBe(10)
  })
})
