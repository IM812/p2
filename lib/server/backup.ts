import { createWriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createGzip } from 'node:zlib'
import { once } from 'node:events'
import { Client } from 'pg'
import { databaseConnection } from './db-url'

// Message history that is only useful for analytics; it is ~2 GB and can be rebuilt by the workers.
export const BULK_TABLES = new Set(['incoming_messages', 'processing_results'])
const FETCH_SIZE = 1000

export const BACKUP_DATA_FILE = 'db-data.ndjson.gz'
export const BACKUP_MANIFEST_FILE = 'manifest.json'

export interface BackupManifest {
  createdAt: string
  full: boolean
  skippedBulkTables: string[]
  tableOrder: string[]
  rowCounts: Record<string, number>
}

export function sortByForeignKeys(tables: string[], edges: Array<{ child: string; parent: string }>, onCycle?: (count: number) => void) {
  const deps = new Map(tables.map((t) => [t, new Set<string>()]))
  for (const { child, parent } of edges) {
    if (child !== parent && deps.has(child) && deps.has(parent)) deps.get(child)!.add(parent)
  }
  const ordered: string[] = []
  const remaining = new Set(tables)
  while (remaining.size > 0) {
    const ready = [...remaining].filter((t) => [...deps.get(t)!].every((p) => !remaining.has(p))).sort()
    if (ready.length === 0) {
      const cyclic = [...remaining].sort()
      onCycle?.(cyclic.length)
      ordered.push(...cyclic)
      break
    }
    for (const t of ready) {
      ordered.push(t)
      remaining.delete(t)
    }
  }
  return ordered
}

/** Dumps every public table as gzipped NDJSON (one consistent snapshot) plus a manifest into `outDir`. */
export async function createDbBackup(opts: { outDir: string; full?: boolean; log?: (line: string) => void }): Promise<BackupManifest & { dataPath: string; manifestPath: string }> {
  const { outDir, full = false, log = () => undefined } = opts
  const conn = databaseConnection()
  if (!conn) throw new Error('DATABASE_URL не задан')
  await mkdir(outDir, { recursive: true })

  const client = new Client({ connectionString: conn.connectionString, ssl: conn.ssl, application_name: 'tg-backup' })
  await client.connect()
  try {
    const tables = (
      await client.query<{ relname: string }>(
        `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r' order by 1`,
      )
    ).rows.map((r) => r.relname)

    const edges = (
      await client.query<{ child: string; parent: string }>(
        `select cc.relname as child, pc.relname as parent
         from pg_constraint k
         join pg_class cc on cc.oid = k.conrelid
         join pg_class pc on pc.oid = k.confrelid
         join pg_namespace n on n.oid = cc.relnamespace
         where k.contype = 'f' and n.nspname = 'public'`,
      )
    ).rows

    const ordered = sortByForeignKeys(tables, edges, (count) => log(`FK cycle among ${count} tables; restore drops and recreates FKs, so order does not matter`))
    const dataPath = path.join(outDir, BACKUP_DATA_FILE)
    const gzip = createGzip({ level: 6 })
    const file = createWriteStream(dataPath)
    gzip.pipe(file)

    const counts: Record<string, number> = {}
    const skipped: string[] = []

    // One snapshot for the whole dump so tables stay consistent with each other.
    await client.query('begin transaction isolation level repeatable read read only')
    for (const table of ordered) {
      if (!full && BULK_TABLES.has(table)) {
        skipped.push(table)
        continue
      }
      const ident = `"${table.replace(/"/g, '""')}"`
      await client.query(`declare backup_cursor no scroll cursor for select to_jsonb(t) as r from ${ident} t`)
      let total = 0
      for (;;) {
        const { rows } = await client.query<{ r: unknown }>(`fetch ${FETCH_SIZE} from backup_cursor`)
        if (rows.length === 0) break
        total += rows.length
        const line = JSON.stringify({ t: table, rows: rows.map((r) => r.r) }) + '\n'
        if (!gzip.write(line)) await once(gzip, 'drain')
      }
      await client.query('close backup_cursor')
      counts[table] = total
      log(`${table}: ${total}`)
    }
    await client.query('commit')

    gzip.end()
    await once(file, 'finish')

    const manifest: BackupManifest = {
      createdAt: new Date().toISOString(),
      full,
      skippedBulkTables: skipped,
      tableOrder: ordered.filter((t) => !skipped.includes(t)),
      rowCounts: counts,
    }
    const manifestPath = path.join(outDir, BACKUP_MANIFEST_FILE)
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
    return { ...manifest, dataPath, manifestPath }
  } finally {
    await client.end()
  }
}
