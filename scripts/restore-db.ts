import { createReadStream } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import { Client } from 'pg'
import { databaseConnection } from '../lib/server/db-url'
import { applyMigrations } from '../lib/server/migrations'

const BATCH = 500

async function main() {
  const args = process.argv.slice(2)
  const dirArg = args.find((a) => !a.startsWith('--')) ?? 'backup-out'
  const file = path.join(path.resolve(dirArg), 'db-data.ndjson.gz')

  const conn = databaseConnection()
  if (!conn) {
    console.error('DATABASE_URL is not set')
    process.exit(1)
  }
  const client = new Client({ connectionString: conn.connectionString, ssl: conn.ssl, application_name: 'tg-restore' })
  await client.connect()
  try {
    console.log('Creating schema from db/migrations...')
    await applyMigrations(client, console.log)

    // Tables reference each other in cycles and the DB user is not a superuser, so FKs are dropped for the load
    // and recreated (and validated) afterwards instead of depending on insert order.
    const fks = (
      await client.query<{ tbl: string; name: string; def: string }>(
        `select c.relname as tbl, k.conname as name, pg_get_constraintdef(k.oid) as def
         from pg_constraint k
         join pg_class c on c.oid = k.conrelid
         join pg_namespace n on n.oid = c.relnamespace
         where k.contype = 'f' and n.nspname = 'public'`,
      )
    ).rows
    const quote = (s: string) => `"${s.replace(/"/g, '""')}"`
    for (const fk of fks) await client.query(`alter table ${quote(fk.tbl)} drop constraint ${quote(fk.name)}`)

    const restored: Record<string, number> = {}
    const touched = new Set<string>()
    try {
      const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })
      for await (const line of lines) {
        if (!line) continue
        const { t, rows } = JSON.parse(line) as { t: string; rows: unknown[] }
        // schema_migrations is already filled by applyMigrations above.
        if (t === 'schema_migrations') continue
        const ident = quote(t)
        for (let i = 0; i < rows.length; i += BATCH) {
          const chunk = JSON.stringify(rows.slice(i, i + BATCH))
          const res = await client.query(
            `insert into ${ident} overriding system value
             select * from jsonb_populate_recordset(null::${ident}, $1::jsonb)
             on conflict do nothing`,
            [chunk],
          )
          restored[t] = (restored[t] ?? 0) + (res.rowCount ?? 0)
        }
        touched.add(t)
      }
    } finally {
      console.log('Restoring foreign keys...')
      for (const fk of fks) {
        const add = (suffix: string) => client.query(`alter table ${quote(fk.tbl)} add constraint ${quote(fk.name)} ${fk.def}${suffix}`)
        try {
          await add('')
        } catch (err) {
          // Rows that point into tables left out of the backup (incoming_messages, processing_results) cannot be validated.
          // NOT VALID keeps the constraint enforced for new rows without checking the old ones.
          if ((err as { code?: string }).code !== '23503') throw err
          console.warn(`${fk.tbl}.${fk.name}: some rows reference data that is not in the backup; added as NOT VALID`)
          await add(' not valid')
        }
      }
    }

    // Sequences are not part of the row data; move them past the restored ids.
    const serials = await client.query<{ tbl: string; col: string; seq: string }>(
      `select c.relname as tbl, a.attname as col, pg_get_serial_sequence(format('%I', c.relname), a.attname) as seq
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where n.nspname = 'public' and c.relkind = 'r'`,
    )
    for (const { tbl, col, seq } of serials.rows) {
      if (!seq || !touched.has(tbl)) continue
      await client.query(`select setval($1, greatest(coalesce((select max("${col}") from "${tbl}"), 0), 1))`, [seq])
    }

    for (const [table, count] of Object.entries(restored)) console.log(`${table}: ${count}`)
    console.log('\nRestore finished')
  } finally {
    await client.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
