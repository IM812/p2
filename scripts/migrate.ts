import { Client } from 'pg'
import { databaseConnection } from '../lib/server/db-url'
import { applyMigrations } from '../lib/server/migrations'

async function main() {
  const conn = databaseConnection()
  if (!conn) {
    console.error('DATABASE_URL is not set')
    process.exit(1)
  }
  console.log(`TLS: ${conn.tls.detail}`)
  const client = new Client({ connectionString: conn.connectionString, ssl: conn.ssl, application_name: 'tg-migrate' })
  await client.connect()
  try {
    await applyMigrations(client, console.log)
    console.log('migrations up to date')
  } finally {
    await client.end()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
