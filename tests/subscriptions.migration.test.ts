import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let pg: PGlite
let accountId: string
let categoryId: string

async function rejects(sql: string, params: unknown[] = []) {
  await expect(pg.query(sql, params)).rejects.toThrow()
}

beforeAll(async () => {
  pg = await PGlite.create()
  const dir = path.join(__dirname, '..', 'db', 'migrations')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await pg.exec(readFileSync(path.join(dir, file), 'utf8'))
  }
  const cat = await pg.query<{ id: string }>(`insert into categories (slug, name) values ('c1','C1') returning id`)
  categoryId = cat.rows[0].id
  const acc = await pg.query<{ id: string }>(
    `insert into telegram_accounts (display_name, phone, phone_masked) values ('a1', '+10000000001', '+1000***0001') returning id`,
  )
  accountId = acc.rows[0].id
}, 60_000)

afterAll(async () => {
  await pg?.close()
})

async function newTarget(username: string) {
  const r = await pg.query<{ id: string }>(`insert into sub_targets (url, username) values ($1, $2) returning id`, [
    `https://t.me/${username}`,
    username,
  ])
  return r.rows[0].id
}

describe('070_subscriptions migration', () => {
  it('creates all subscription tables', async () => {
    const r = await pg.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_name like 'sub\\_%' order by 1`,
    )
    expect(r.rows.map((x) => x.table_name)).toEqual([
      'sub_account_cooldown',
      'sub_account_state',
      'sub_events',
      'sub_job_items',
      'sub_jobs',
      'sub_targets',
    ])
  })

  it('keeps one live target per username, case-insensitive, but allows re-adding after archive', async () => {
    const id = await newTarget('PublicChan')
    await rejects(`insert into sub_targets (url, username) values ('x', 'publicchan')`)
    await pg.query(`update sub_targets set archived_at = now() where id = $1`, [id])
    await newTarget('publicchan')
  })

  it('validates job action, scope, status and limit range', async () => {
    const t = await newTarget('jobs_chan')
    const ok = `insert into sub_jobs (target_id, action, scope, category_id, limit_count) values ($1, $2, $3, $4, $5)`
    await pg.query(ok, [t, 'check', 'category', categoryId, 5])
    await rejects(ok, [t, 'spam', 'category', categoryId, 5])
    await rejects(ok, [t, 'check', 'everyone', categoryId, 5])
    await rejects(ok, [t, 'check', 'category', categoryId, 0])
    await rejects(ok, [t, 'check', 'category', categoryId, 51])
  })

  it('defaults a new job to queued with an empty summary', async () => {
    const t = await newTarget('defaults_chan')
    const r = await pg.query<{ status: string; summary: object }>(
      `insert into sub_jobs (target_id, action, scope) values ($1, 'check', 'accounts') returning status, summary`,
      [t],
    )
    expect(r.rows[0]).toEqual({ status: 'queued', summary: {} })
  })

  it('deleting a target cascades to its jobs', async () => {
    const t = await newTarget('cascade_chan')
    await pg.query(`insert into sub_jobs (target_id, action, scope) values ($1, 'check', 'accounts')`, [t])
    await pg.query(`delete from sub_targets where id = $1`, [t])
    const r = await pg.query(`select 1 from sub_jobs where target_id = $1`, [t])
    expect(r.rows).toHaveLength(0)
  })

  it('enforces one item per account per job and cascades from the job', async () => {
    const t = await newTarget('items_chan')
    const job = await pg.query<{ id: string }>(
      `insert into sub_jobs (target_id, action, scope) values ($1, 'check', 'accounts') returning id`,
      [t],
    )
    const jobId = job.rows[0].id
    await pg.query(`insert into sub_job_items (job_id, account_id) values ($1, $2)`, [jobId, accountId])
    await rejects(`insert into sub_job_items (job_id, account_id) values ($1, $2)`, [jobId, accountId])
    await pg.query(`delete from sub_jobs where id = $1`, [jobId])
    const left = await pg.query(`select 1 from sub_job_items where job_id = $1`, [jobId])
    expect(left.rows).toHaveLength(0)
  })

  it('stores per-account state and cooldown with one row each', async () => {
    const t = await newTarget('state_chan')
    await pg.query(`insert into sub_account_state (account_id, target_id, state) values ($1, $2, 'member')`, [accountId, t])
    await rejects(`insert into sub_account_state (account_id, target_id, state) values ($1, $2, 'member')`, [accountId, t])
    await rejects(`insert into sub_account_state (account_id, target_id, state) values ($1, $2, 'weird')`, [accountId, t])
    await pg.query(`insert into sub_account_cooldown (account_id, until, reason) values ($1, now() + interval '1 hour', 'FloodWait 3600s')`, [accountId])
    await rejects(`insert into sub_account_cooldown (account_id, until) values ($1, now())`, [accountId])
  })

  it('keeps events after their job is deleted', async () => {
    const t = await newTarget('events_chan')
    const job = await pg.query<{ id: string }>(
      `insert into sub_jobs (target_id, action, scope) values ($1, 'check', 'accounts') returning id`,
      [t],
    )
    await pg.query(`insert into sub_events (job_id, target_id, type) values ($1, $2, 'job.created')`, [job.rows[0].id, t])
    await pg.query(`delete from sub_jobs where id = $1`, [job.rows[0].id])
    const r = await pg.query<{ job_id: string | null }>(`select job_id from sub_events where type = 'job.created' and target_id = $1`, [t])
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].job_id).toBeNull()
  })

  it('is idempotent: re-running the migration changes nothing', async () => {
    const sql = readFileSync(path.join(__dirname, '..', 'db', 'migrations', '070_subscriptions.sql'), 'utf8')
    await pg.exec(sql)
  })
})
