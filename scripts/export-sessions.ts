/**
 * Decrypts every stored Telegram session into a JSON file for backup (tdata / Telethon via sessions-to-tdata.py).
 * Read-only: it never connects to Telegram, so the worker's live sessions are not touched.
 *
 *   DATABASE_URL=... SESSION_ENCRYPTION_KEY=... npx tsx scripts/export-sessions.ts [out.json]
 *
 * The output holds full account access. Keep it offline and never commit it.
 */
import { writeFileSync } from 'node:fs'
import pg from 'pg'
import { decryptSession } from '../lib/runtime/crypto'

interface Row {
  id: string
  display_name: string | null
  username: string | null
  phone: string | null
  telegram_id: string | null
  api_id: number | null
  status: string
  session_encrypted: string
}

/** GramJS StringSession: "1" + base64(dcId u8, addrLen i16be, addr, port i16be, authKey 256 bytes). */
function parseGramJsSession(session: string) {
  if (!session.startsWith('1')) throw new Error('неизвестная версия StringSession')
  const buf = Buffer.from(session.slice(1), 'base64')
  const dcId = buf.readUInt8(0)
  const addrLen = buf.readInt16BE(1)
  const server = buf.subarray(3, 3 + addrLen).toString('utf8')
  const port = buf.readInt16BE(3 + addrLen)
  const authKey = buf.subarray(5 + addrLen)
  if (authKey.length !== 256) throw new Error(`ключ авторизации ${authKey.length} байт вместо 256`)
  return { dcId, server, port, authKeyHex: authKey.toString('hex') }
}

async function main() {
  const out = process.argv[2] || 'sessions-backup.json'
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL не задан')
  const client = new pg.Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false } })
  await client.connect()
  try {
    const { rows } = await client.query<Row>(
      `select id, display_name, username, phone, telegram_id, api_id, status, session_encrypted
       from telegram_accounts where session_encrypted is not null order by display_name`,
    )
    const accounts = []
    for (const r of rows) {
      try {
        const gramjsSession = decryptSession(r.session_encrypted)
        accounts.push({
          id: r.id,
          name: r.display_name,
          username: r.username,
          phone: r.phone,
          telegramId: r.telegram_id,
          apiId: r.api_id,
          status: r.status,
          gramjsSession,
          ...parseGramJsSession(gramjsSession),
        })
      } catch (err) {
        console.error(`✗ ${r.display_name ?? r.id}: ${(err as Error).message}`)
      }
    }
    writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), accounts }, null, 2), { mode: 0o600 })
    console.log(`Сохранено сессий: ${accounts.length} из ${rows.length} → ${out}`)
  } finally {
    await client.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
