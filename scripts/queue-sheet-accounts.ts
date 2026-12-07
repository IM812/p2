/**
 * Puts accounts from a public Google Sheet into the import queue. The worker then moves them onto nodes one by one with
 * a pause between them (settings on the «Ноды» page). Nothing connects to Telegram here.
 *
 *   pnpm exec tsx --env-file=.env scripts/queue-sheet-accounts.ts <sheetId> [--skip "Tab A,Tab B"] [--dry]
 *
 * Every tab with «Tg api session» / «session» columns is read; rows already queued or already in the panel are skipped.
 */
import pg from 'pg'
import { encryptSession } from '../lib/runtime/crypto'
import { databaseConnection } from '../lib/server/db-url'

const SESSION_RE = /^1[A-Za-z0-9+/=_-]{200,}$/

function parseCsv(text: string) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), i++
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') row.push(cell), (cell = '')
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell), rows.push(row), (row = []), (cell = '')
    } else cell += ch
  }
  if (cell || row.length) row.push(cell), rows.push(row)
  return rows
}

async function tabs(sheetId: string) {
  const html = await (await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/htmlview`)).text()
  return [...html.matchAll(/\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"/g)].map((m) => ({ name: JSON.parse(`"${m[1]}"`) as string, gid: m[2] }))
}

async function main() {
  const [sheetId, ...rest] = process.argv.slice(2)
  if (!sheetId) throw new Error('Укажите id таблицы')
  const dry = rest.includes('--dry')
  const skipArg = rest[rest.indexOf('--skip') + 1]
  const skip = new Set(['Удаленные аккаунты', 'Инструкция', ...(rest.includes('--skip') && skipArg ? skipArg.split(',').map((s) => s.trim()) : [])])

  const conn = databaseConnection()
  if (!conn) throw new Error('DATABASE_URL is not set')
  const db = new pg.Client({ connectionString: conn.connectionString, ssl: conn.ssl, application_name: 'tg-sheet-import' })
  await db.connect()
  const known = new Set((await db.query<{ id: string }>(`select telegram_id as id from telegram_accounts where telegram_id is not null union select telegram_user_id from account_import_queue where telegram_user_id is not null`)).rows.map((r) => r.id))
  const knownPhones = new Set((await db.query<{ p: string }>(`select regexp_replace(phone, '\\D', '', 'g') as p from telegram_accounts`)).rows.map((r) => r.p))

  let queued = 0
  for (const tab of await tabs(sheetId)) {
    if (skip.has(tab.name)) continue
    const csv = await (await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${tab.gid}`)).text()
    const [header, ...rows] = parseCsv(csv)
    if (!header) continue
    const col = (re: RegExp) => header.findIndex((h) => re.test(h.trim()))
    const sessionCols = header.map((h, i) => (/session/i.test(h) ? i : -1)).filter((i) => i >= 0)
    if (!sessionCols.length) continue
    const [iName, iUser, iGoal, iId, iPhone, iApiId, iApiHash] = [/^имя$/i, /^user ?name$/i, /goal/i, /^user ?id$/i, /phone/i, /api id/i, /api hash/i].map(col)
    let tabQueued = 0
    for (const r of rows) {
      const sessions = sessionCols.map((i) => (r[i] ?? '').trim()).filter((s) => SESSION_RE.test(s))
      if (!sessions.length) continue
      const userId = (r[iId] ?? '').replace(/\D/g, '') || null
      const phone = (r[iPhone] ?? '').replace(/\D/g, '') || null
      if ((userId && known.has(userId)) || (phone && knownPhones.has(phone))) continue
      const apiId = /^\d{3,10}$/.test((r[iApiId] ?? '').trim()) ? r[iApiId].trim() : null
      const apiHash = /^[0-9a-f]{32}$/i.test((r[iApiHash] ?? '').trim()) ? r[iApiHash].trim().toLowerCase() : null
      const username = (r[iUser] ?? '').trim().replace(/^@/, '')
      const name = (r[iName] ?? '').trim() || (/^[a-z]\w{3,}$/i.test(username) ? `@${username}` : `Аккаунт ${phone?.slice(-4) ?? ''}`.trim())
      const goal = (r[iGoal] ?? '').trim()
      if (userId) known.add(userId)
      if (phone) knownPhones.add(phone)
      tabQueued++
      if (dry) continue
      await db.query(
        `insert into account_import_queue (source, display_name, username, phone, telegram_user_id, note, api_id, api_hash_encrypted, session_encrypted, alt_session_encrypted)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict do nothing`,
        [
          tab.name,
          name.slice(0, 120),
          /^[a-z]\w{3,}$/i.test(username) ? username : null,
          phone,
          userId,
          goal && goal !== '-' ? `Цель в таблице: ${goal}` : '',
          apiId && apiHash ? apiId : null,
          apiId && apiHash ? encryptSession(apiHash) : null,
          encryptSession(sessions[0]),
          sessions[1] && sessions[1] !== sessions[0] ? encryptSession(sessions[1]) : null,
        ],
      )
    }
    if (tabQueued) console.log(`${tab.name}: ${tabQueued}`)
    queued += tabQueued
  }
  console.log(`${dry ? 'Would queue' : 'Queued'} ${queued} account(s)`)
  await db.end()
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
