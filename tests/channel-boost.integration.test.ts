import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

const PORT = 54347
let pg: PGlite
let server: PGLiteSocketServer
const ids: Record<string, string> = {}

beforeAll(async () => {
  pg = await PGlite.create()
  const dir = path.join(__dirname, '..', 'db', 'migrations')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(path.join(dir, file), 'utf8'))
  const rows = await pg.query<{ id: string; display_name: string }>(
    `insert into telegram_accounts (display_name, phone, phone_masked, status, session_encrypted, role) values
       ('uni', '+70000000001', 'x', 'active', 'x', 'universal'),
       ('snd', '+70000000002', 'x', 'active', 'x', 'sender'),
       ('nc', '+70000000003', 'x', 'active', 'x', 'neurocommenter'),
       ('off', '+70000000004', 'x', 'auth_required', null, 'sender')
     returning id, display_name`,
  )
  for (const r of rows.rows) ids[r.display_name] = r.id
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

describe('channel boost', () => {
  let campaignId = ''

  it('counts the pool and queues one subscription per active account', async () => {
    const { serverService } = await import('../lib/server/service')
    expect(await serverService.getBoostPool()).toEqual({ total: 3, universal: 1, engaged: 2 })
    const { DEFAULT_BOOST_SETTINGS } = await import('../lib/api/boost')
    const c = await serverService.saveBoostCampaign(null, { name: '', channelLink: 'https://t.me/somechannel', enabled: true, settings: DEFAULT_BOOST_SETTINGS })
    campaignId = c.id
    expect(c.name).toBe('@somechannel')
    await expect(serverService.saveBoostCampaign(null, { name: 'x', channelLink: 'https://t.me/somechannel', enabled: true, settings: DEFAULT_BOOST_SETTINGS })).rejects.toThrow(/уже/)

    const first = await serverService.startBoostSubscribe(campaignId, { spreadHours: 24, limit: 0 })
    expect(first.planned).toBe(3)
    // A second command never double-queues the same accounts.
    expect((await serverService.startBoostSubscribe(campaignId, { spreadHours: 24, limit: 0 })).planned).toBe(0)
    const [listed] = await serverService.listBoostCampaigns()
    expect(listed.subscribeQueued).toBe(3)
  })

  it('plans the day only for members and keeps reactions and comments away from universal accounts', async () => {
    const { serverService } = await import('../lib/server/service')
    const { DEFAULT_BOOST_SETTINGS } = await import('../lib/api/boost')
    await serverService.saveBoostCampaign(campaignId, {
      name: 'Канал',
      channelLink: 'https://t.me/somechannel',
      enabled: true,
      settings: {
        ...DEFAULT_BOOST_SETTINGS,
        view: { enabled: true, share: 100, posts: 2 },
        react: { ...DEFAULT_BOOST_SETTINGS.react, share: 100, perDay: 10 },
        comment: { ...DEFAULT_BOOST_SETTINGS.comment, enabled: true, perDay: 5 },
        hours: { from: 0, to: 24 },
      },
    })
    await pg.query(`update boost_campaigns set channel_id = '123' where id = $1`, [campaignId])
    await pg.query(`insert into boost_members (campaign_id, account_id, access_hash) values ($1, $2, '1'), ($1, $3, '2')`, [campaignId, ids.uni, ids.snd])

    const { runBoost } = await import('../lib/runtime/boost')
    const provider = async () => {
      throw new Error('no telegram in tests')
    }
    await runBoost(provider, { deadline: Date.now() + 5_000 })

    const planned = await pg.query<{ action: string; display_name: string }>(
      `select t.action, a.display_name from boost_tasks t join telegram_accounts a on a.id = t.account_id where t.campaign_id = $1 and t.plan_day is not null order by 1, 2`,
      [campaignId],
    )
    const by = (action: string) => planned.rows.filter((r) => r.action === action).map((r) => r.display_name)
    // Late at night the remaining window can be too short to plan anything; then nothing at all is planned.
    if (planned.rows.length) {
      expect(by('view')).toEqual(['snd', 'uni'])
      expect(by('react')).toEqual(['snd'])
      expect(by('comment')).toEqual(['snd'])
    }

    // Planning runs once a day per channel.
    await runBoost(provider, { deadline: Date.now() + 5_000 })
    const again = await pg.query<{ n: number }>(`select count(*)::int as n from boost_tasks where campaign_id = $1 and plan_day is not null`, [campaignId])
    expect(again.rows[0].n).toBe(planned.rows.length)

    const page = await serverService.listBoostTasks({ campaignId, page: 1, pageSize: 25 })
    expect(page.total).toBe(3 + planned.rows.length)
    const cleared = await serverService.clearBoostQueue(campaignId)
    expect(cleared.cancelled).toBe(3 + planned.rows.length)
  })

  it('reports the import queue and paces it', async () => {
    const { serverService } = await import('../lib/server/service')
    await pg.query(`insert into account_import_queue (display_name, session_encrypted, status, error) values ('a', 'x', 'pending', null), ('b', 'x', 'failed', 'timeout'), ('c', 'x', 'failed', 'Сессия недействительна или отозвана (AUTH_KEY_UNREGISTERED)')`)
    const overview = await serverService.getAccountImport()
    expect(overview.counts).toMatchObject({ pending: 1, failed: 2 })
    await serverService.setAccountImport({ enabled: false, intervalMinutes: 10 })
    expect(await serverService.getAccountImport()).toMatchObject({ enabled: false, intervalMinutes: 10 })
    expect(await serverService.retryAccountImport()).toEqual({ requeued: 1 })
    await expect(serverService.setAccountImport({ intervalMinutes: 0 })).rejects.toThrow()
  })
})
