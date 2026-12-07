import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { PoolClient } from 'pg'

type MigrationClient = Pick<PoolClient, 'query'>

// Arbitrary constant shared by every process that migrates this database (panel, cron, VPS worker, CLI).
const MIGRATION_LOCK_KEY = 728_431_905
const MIGRATION_LOCK_TIMEOUT_MS = 3_000
const MIGRATION_LOCK_ATTEMPTS = 10
const LOCK_NOT_AVAILABLE = '55P03'

export function migrationsDir() {
  return path.join(process.cwd(), 'db', 'migrations')
}

/**
 * Applies every pending file from db/migrations in name order, each in its own transaction.
 * A session-level advisory lock serialises concurrent cold starts so a migration never runs twice.
 */
export async function applyMigrations(client: MigrationClient, log: (line: string) => void = () => {}) {
  await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY])
  try {
    await client.query(`create table if not exists schema_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    )`)
    const files = (await readdir(migrationsDir())).filter((f) => f.endsWith('.sql')).sort()
    const applied = new Set((await client.query<{ version: string }>('select version from schema_migrations')).rows.map((r) => r.version))
    const done: string[] = []
    for (const file of files) {
      if (applied.has(file)) continue
      const sql = await readFile(path.join(migrationsDir(), file), 'utf8')
      log(`applying ${file}`)
      for (let attempt = 1; ; attempt++) {
        await client.query('begin')
        try {
          // An ALTER queued behind the worker's open transactions blocks every reader of that table until it gets the
          // lock, which froze the panel. Waiting briefly and retrying keeps readers blocked for seconds at most.
          await client.query(`set local lock_timeout = '${MIGRATION_LOCK_TIMEOUT_MS}ms'`)
          await client.query(sql)
          await client.query('insert into schema_migrations (version) values ($1)', [file])
          await client.query('commit')
          break
        } catch (err) {
          await client.query('rollback').catch(() => {})
          if ((err as { code?: string }).code === LOCK_NOT_AVAILABLE && attempt < MIGRATION_LOCK_ATTEMPTS) {
            log(`${file}: table is busy, retrying (${attempt}/${MIGRATION_LOCK_ATTEMPTS})`)
            await new Promise((resolve) => setTimeout(resolve, attempt * 2_000))
            continue
          }
          const reason = err instanceof Error ? err.message : String(err)
          throw new Error(`Миграция ${file} не применилась: ${reason}`)
        }
      }
      done.push(file)
    }
    return done
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {})
  }
}
