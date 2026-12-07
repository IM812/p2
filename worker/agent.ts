import { assertEncryptionKey, encryptSession } from '../lib/runtime/crypto'
import { errorText, sleep } from '../lib/runtime/events'
import { type NodeLogEntry, nodeLog } from '../lib/runtime/node-log'
import { RELAY_USERNAME } from '../lib/runtime/tg-route'
import { getPool, q, q1 } from '../lib/server/db'
import { sampleResources } from './resources'
import { type RelaySession, startRelay } from './socks-relay'
import { TelegramManager } from './telegram'

/**
 * Node agent: runs on an extra server with its own IP. It holds the live connections of the accounts pinned to this
 * node (receiving their chat messages into the shared database) and serves a SOCKS5 relay through which the primary
 * worker acts for those accounts, so Telegram only ever sees this node's IP for them. AI, delivery, reports and every
 * other job stay on the primary worker.
 */

try {
  process.loadEnvFile?.('.env')
} catch {
  // No .env file: rely on the process environment (systemd).
}
if (process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED

function required(name: string) {
  const v = process.env[name]?.trim()
  if (!v) {
    console.error(`[node] ${name} is not set in .env`)
    process.exit(1)
  }
  return v
}

const NODE_ID = required('NODE_ID').toLowerCase()
const PUBLIC_IP = required('NODE_PUBLIC_IP')
const SOCKS_PORT = Number(process.env.NODE_SOCKS_PORT ?? 1080)
const SOCKS_PASSWORD = required('NODE_SOCKS_PASSWORD')
const ALLOWED = (process.env.NODE_ALLOWED_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
// Every process that resolves routes must know it is this node, so its own accounts are not sent through itself.
process.env.NODE_ID = NODE_ID

if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(NODE_ID)) {
  console.error('[node] NODE_ID: lowercase latin letters, digits and dashes, up to 40 characters')
  process.exit(1)
}
if (SOCKS_PASSWORD.length < 16) {
  console.error('[node] NODE_SOCKS_PASSWORD must be at least 16 characters')
  process.exit(1)
}

const log = (e: Omit<NodeLogEntry, 'node'>) => void nodeLog({ ...e, node: NODE_ID })

/** A heartbeat round trip above this means the shared database is struggling from this node's side. */
const SLOW_DB_MS = 3000
let heartbeatFailing = false

const RELAY_OUTCOME_TEXT: Record<Exclude<RelaySession['outcome'], 'ok'>, string> = {
  refused_client: 'релей отклонил подключение с чужого IP',
  auth_failed: 'релей: неверный логин или пароль клиента',
  blocked_destination: 'релей заблокировал адрес не из сети Telegram',
  unsupported: 'релей: неподдерживаемый запрос клиента',
  upstream_failed: 'релей не смог подключиться к Telegram',
  handshake_timeout: 'релей: клиент не завершил рукопожатие',
  handshake_failed: 'релей: соединение оборвалось до начала работы',
}

function logRelaySession(s: RelaySession) {
  const details = { client: s.client, destination: s.destination, durationMs: s.durationMs, bytesUp: s.bytesUp, bytesDown: s.bytesDown, error: s.error }
  if (s.outcome === 'ok') {
    log({ level: 'info', scope: 'relay', message: 'session closed', details })
    return
  }
  // Failures to reach Telegram are what breaks accounts; probes from outside are only worth a warning.
  const level = s.outcome === 'upstream_failed' ? 'error' : 'warning'
  log({
    level,
    scope: 'relay',
    message: RELAY_OUTCOME_TEXT[s.outcome],
    details: { outcome: s.outcome, ...details },
    key: `${NODE_ID}|relay|${s.outcome}|${s.outcome === 'upstream_failed' ? s.destination : s.client}`,
  })
}

let stopping = false
let notifyPending = false
// A new message wakes the primary worker's queue right away instead of on its next poll.
const telegram = new TelegramManager(() => {
  if (notifyPending) return
  notifyPending = true
  setTimeout(() => {
    notifyPending = false
    q(`select pg_notify('messages_stored', $1)`, [NODE_ID]).catch((err) =>
      log({ level: 'warning', scope: 'db', message: 'не удалось разбудить очередь основного сервера (pg_notify)', details: { error: errorText(err) } }),
    )
  }, 250)
}, NODE_ID)

async function heartbeat(startedAt: Date) {
  const t0 = Date.now()
  const assigned = await q1<{ n: number }>('select count(*)::int as n from telegram_accounts where node_id = $1', [NODE_ID])
  const dbLatencyMs = Date.now() - t0
  if (dbLatencyMs > SLOW_DB_MS) {
    log({ level: 'warning', scope: 'db', message: `база отвечает медленно: ${dbLatencyMs} мс на простой запрос`, details: { dbLatencyMs }, key: `${NODE_ID}|db|slow` })
  }
  await q(`update worker_nodes set last_seen_at = now(), started_at = $2, info = $3::jsonb where id = $1`, [
    NODE_ID,
    startedAt,
    JSON.stringify({
      connectedAccounts: telegram.connectedCount,
      assignedAccounts: assigned?.n ?? 0,
      monitoredChats: telegram.monitoredCount,
      resources: sampleResources(telegram.connectedCount),
      dbLatencyMs,
      version: process.env.npm_package_version ?? null,
    }),
  ])
  if (heartbeatFailing) {
    heartbeatFailing = false
    log({ level: 'info', scope: 'heartbeat', message: 'связь с базой восстановлена', journal: true })
  }
}

function heartbeatFailed(err: unknown) {
  heartbeatFailing = true
  // The panel marks the node offline after missed heartbeats; this line tells why (the journal write may fail too).
  log({ level: 'error', scope: 'heartbeat', message: `не удалось отправить heartbeat в базу: ${errorText(err)}`, key: `${NODE_ID}|heartbeat` })
}

async function main() {
  process.env.DATABASE_APP_NAME ??= `tg-node-${NODE_ID}`
  assertEncryptionKey()

  const other = await q1<{ alive: boolean }>(
    `select last_seen_at > now() - interval '30 seconds' as alive from worker_nodes where id = $1`,
    [NODE_ID],
  )
  if (other?.alive) {
    console.error(`[node] node "${NODE_ID}" already reported a heartbeat less than 30 s ago — another agent with this NODE_ID is running. Exiting.`)
    process.exit(1)
  }

  // Registration keeps the title and limits set in the panel and only refreshes how to reach this node.
  await q(
    `insert into worker_nodes (id, title, public_ip, socks_port, socks_password_encrypted)
     values ($1, $1, $2, $3, $4)
     on conflict (id) do update set public_ip = excluded.public_ip, socks_port = excluded.socks_port,
       socks_password_encrypted = excluded.socks_password_encrypted, updated_at = now()`,
    [NODE_ID, PUBLIC_IP, SOCKS_PORT, encryptSession(SOCKS_PASSWORD)],
  )

  const relay = startRelay({
    port: SOCKS_PORT,
    username: RELAY_USERNAME,
    password: SOCKS_PASSWORD,
    allowedClients: ALLOWED,
    onSession: logRelaySession,
  })
  relay.on('error', (err: NodeJS.ErrnoException) =>
    log({ level: 'error', scope: 'relay', message: `релей не запустился на порту ${SOCKS_PORT}: ${err.code ?? err.message}` }),
  )
  if (ALLOWED.length === 0) log({ level: 'warning', scope: 'relay', message: 'NODE_ALLOWED_IPS пуст — релей защищён только файрволом и паролем', journal: true })

  const startedAt = new Date()
  await heartbeat(startedAt)
  log({ level: 'info', scope: 'status', message: `запущена (${PUBLIC_IP}, релей на :${SOCKS_PORT})`, journal: true })
  void telegram.reconcile().catch((err) => log({ level: 'error', scope: 'reconcile', message: `первая синхронизация аккаунтов не удалась: ${errorText(err)}` }))

  let reconciling = false
  const timers = [
    setInterval(() => heartbeat(startedAt).catch(heartbeatFailed), 15_000),
    setInterval(async () => {
      if (reconciling) return
      reconciling = true
      try {
        await telegram.reconcile()
      } catch (err) {
        log({ level: 'error', scope: 'reconcile', message: `синхронизация аккаунтов не удалась: ${errorText(err)}`, key: `${NODE_ID}|reconcile` })
      } finally {
        reconciling = false
      }
    }, 20_000),
  ]

  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`[node] ${signal} received, shutting down`)
    timers.forEach(clearInterval)
    relay.close()
    await telegram.shutdown()
    await nodeLog({ level: 'info', node: NODE_ID, scope: 'status', message: `остановлена (${signal})`, journal: true })
    await q(`update worker_nodes set last_seen_at = now() - interval '1 minute' where id = $1`, [NODE_ID]).catch(() => {})
    await sleep(100)
    await getPool().end().catch(() => {})
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error('[node] fatal', err)
  process.exit(1)
})
