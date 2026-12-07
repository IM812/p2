import { hostname } from 'node:os'
import type { PoolClient } from 'pg'
import { processMessage } from '../lib/pipeline/process'
import { aiReady, configuredAi, loadAiConfig } from '../lib/runtime/ai-runner'
import { claimBulkCommand, claimCommand, finishCommand, runCommand } from '../lib/runtime/commands'
import { assertEncryptionKey } from '../lib/runtime/crypto'
import { pollBotUpdates } from '../lib/runtime/bot-updates'
import { pollConversations } from '../lib/runtime/conversations'
import { deliverPending, requeueStuckDeliveries } from '../lib/runtime/delivery'
import { errorText, logEvent, sleep } from '../lib/runtime/events'
import { runChatActivity } from '../lib/runtime/chat-activity'
import { runGrowth } from '../lib/runtime/growth'
import { runNeurocommenting } from '../lib/runtime/neurocomment'
import { runProvocations } from '../lib/runtime/provocations'
import { runBoost } from '../lib/runtime/boost'
import { runChannelRepost } from '../lib/runtime/repost'
import { releaseInterruptedImports, runAccountImport } from '../lib/runtime/account-import'
import { pollChatReplies } from '../lib/runtime/redirect'
import { runNcViewsJobs } from '../lib/runtime/nc-monitor'
import { runReports } from '../lib/runtime/reports'
import { telegramConfiguredAnywhere } from '../lib/runtime/secrets'
import { expirePendingAuth } from '../lib/runtime/tg-auth'
import { scheduleSpamChecks } from '../lib/runtime/tg-tools'
import { reconcileCatalog, SERVERLESS_WORKER_ID, TICK_LOCK } from '../lib/runtime/tick'
import { limitAi } from '../lib/pipeline/limit'
import { getPool, q, q1 } from '../lib/server/db'
import { prefilterBatch, sqlPipelineStore } from '../lib/server/pipeline-store'
import { describeProxy, parseProxyUrl } from '../lib/telegram-proxy'
import type { AppSettings } from '../lib/types'
import { createNodeWatcher } from './node-watch'
import { sampleResources } from './resources'
import { TelegramManager } from './telegram'

try {
  process.loadEnvFile?.('.env')
} catch {
  // No .env file: rely on the process environment (systemd, Docker, PM2).
}

// LISTEN/NOTIFY and session advisory locks need a direct connection; transaction poolers (PgBouncer, Neon "-pooler") break both.
if (process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED

const WORKER_ID = process.env.WORKER_ID ?? `${hostname()}-${process.pid}`
const LOCK_KEY = 815_204_771 // Arbitrary constant: only one worker may own Telegram connections.

/** Masked for the panel; "invalid: …" surfaces a broken TELEGRAM_PROXY without leaking the secret. */
function defaultProxyDescription() {
  const raw = process.env.TELEGRAM_PROXY?.trim()
  if (!raw) return null
  try {
    return describeProxy(parseProxyUrl(raw))
  } catch (err) {
    return `Ошибка TELEGRAM_PROXY: ${err instanceof Error ? err.message : String(err)}`
  }
}

let stopping = false
let settings: AppSettings
let wakeQueue: () => void = () => {}
let wakeCommands: () => void = () => {}
let inFlight = 0
let neurocommenting = false
let provoking = false
let boosting = false
let importing = false
let importStartedAt = 0
let importRun = 0
let growing = false
let chatting = false
let pollingBots = false
let redirecting = false

const telegram = new TelegramManager(() => wakeQueue())

async function loadSettings() {
  const row = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  if (!row) throw new Error('app_settings пуст: выполните pnpm db:migrate')
  settings = row.data
}

function waiter(ms: number, register: (fn: () => void) => void) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    register(() => {
      clearTimeout(t)
      resolve()
    })
  })
}

// ───────────── Commands from the admin panel ─────────────

const hooks = {
  onReload: async () => {
    await loadSettings()
    await telegram.reconcile()
  },
  onLogout: (accountId: string) => telegram.disconnect(accountId),
}

async function commandLoop() {
  while (!stopping) {
    const cmd = await claimCommand().catch((err) => {
      console.error('[worker] command poll failed', errorText(err))
      return null
    })
    if (!cmd) {
      await waiter(2000, (fn) => (wakeCommands = fn))
      continue
    }
    try {
      await runCommand(cmd, telegram.clients, hooks)
      await finishCommand(cmd, null)
      // A freshly authorized account should start streaming right away.
      if (cmd.type === 'sign_in' || cmd.type === 'check_password') await telegram.reconcile()
    } catch (err) {
      await finishCommand(cmd, err)
    }
    if (settings.telegramRequestDelayMs > 0) await sleep(settings.telegramRequestDelayMs)
  }
}

const BULK_CONCURRENCY = 10

async function bulkLoop() {
  while (!stopping) {
    const cmd = await claimBulkCommand().catch((err) => {
      console.error('[worker] bulk command poll failed', errorText(err))
      return null
    })
    if (!cmd) {
      await sleep(5000)
      continue
    }
    try {
      await runCommand(cmd, telegram.clients, hooks)
      await finishCommand(cmd, null)
    } catch (err) {
      await finishCommand(cmd, err)
    }
  }
}

async function deliveryLoop() {
  while (!stopping) {
    try {
      const sent = await deliverPending(telegram.clients, { deadline: Date.now() + 60_000, delayMs: settings.telegramRequestDelayMs ?? 350 })
      if (sent === 0) await sleep(3000)
    } catch (err) {
      console.error('[worker] delivery failed', errorText(err))
      await sleep(5000)
    }
  }
}

async function listen() {
  let client: PoolClient | null = null
  while (!stopping) {
    try {
      client = await getPool().connect()
      // Node agents announce stored messages so the queue does not wait for its next poll.
      client.on('notification', (n) => (n.channel === 'messages_stored' ? wakeQueue() : wakeCommands()))
      await client.query('listen worker_commands')
      await client.query('listen messages_stored')
      await new Promise<void>((_, reject) => client!.on('error', reject))
    } catch (err) {
      client?.release(true)
      if (stopping) return
      console.warn('[worker] LISTEN connection lost, falling back to polling', errorText(err))
      client = null
      await sleep(5000)
    }
  }
}

// ───────────── Message processing queue ─────────────

// processingConcurrency limits AI calls; filter-only messages (the vast majority) wait on the database and run wider.
let ai = configuredAi
let aiLimit = 0

async function queueLoop() {
  while (!stopping) {
    const aiConcurrency = Math.max(1, settings.processingConcurrency ?? 4)
    if (aiConcurrency !== aiLimit) {
      ai = limitAi(configuredAi, aiConcurrency)
      aiLimit = aiConcurrency
    }
    const free = Math.max(0, Math.min(32, aiConcurrency * 4) - inFlight)
    if (free === 0) {
      await waiter(500, (fn) => (wakeQueue = fn))
      continue
    }
    const pre = await prefilterBatch(400).catch((err) => {
      console.error('[worker] prefilter failed', errorText(err))
      return null
    })
    if (pre && pre.rejected + pre.survivors.length > 0) {
      for (const id of pre.survivors) {
        inFlight++
        processMessage(id, sqlPipelineStore, ai)
          .catch((err) => console.error('[worker] pipeline crashed', id, errorText(err)))
          .finally(() => {
            inFlight--
            wakeQueue()
          })
      }
      continue
    }
    const claimed = await q<{ message_id: string }>(
      `update processing_results set status = 'processing', locked_at = now(), updated_at = now()
       where message_id in (
         select message_id from processing_results
         where status = 'pending' and next_attempt_at <= now()
         order by next_attempt_at for update skip locked limit $1)
       returning message_id`,
      [free],
    ).catch((err) => {
      console.error('[worker] queue poll failed', errorText(err))
      return []
    })
    for (const { message_id } of claimed) {
      inFlight++
      processMessage(message_id, sqlPipelineStore, ai)
        .catch((err) => console.error('[worker] pipeline crashed', message_id, errorText(err)))
        .finally(() => {
          inFlight--
          wakeQueue()
        })
    }
    if (claimed.length === 0) await waiter(1500, (fn) => (wakeQueue = fn))
  }
}

// ───────────── Housekeeping ─────────────

async function heartbeat(startedAt: Date) {
  const [depth, ai, tg] = await Promise.all([
    q1<{ n: number }>(`select count(*)::int as n from processing_results where status in ('pending','processing')`),
    loadAiConfig(),
    telegramConfiguredAnywhere(),
  ])
  await q(
    `insert into worker_heartbeats (worker_id, started_at, last_seen_at, info) values ($1, $2, now(), $3::jsonb)
     on conflict (worker_id) do update set last_seen_at = now(), info = excluded.info`,
    [
      WORKER_ID,
      startedAt,
      JSON.stringify({
        mode: 'vps',
        telegramConfigured: !!tg,
        aiConfigured: aiReady(ai),
        defaultProxy: defaultProxyDescription(),
        connectedAccounts: telegram.connectedCount,
        relayedAccounts: telegram.relayCount,
        resources: sampleResources(telegram.connectedCount),
        monitoredChats: telegram.monitoredCount,
        queueDepth: depth?.n ?? 0,
      }),
    ],
  )
}

async function housekeeping() {
  // Messages stuck in "processing" after a crash go back to the queue.
  await q(`update processing_results set status = 'pending', locked_at = null where status = 'processing' and locked_at < now() - interval '10 minutes'`)
  await q(`delete from incoming_messages m where m.received_at < now() - make_interval(days => $1)
           and not exists (select 1 from applications a where a.message_id = m.id)`, [settings.messageRetentionDays])
  await q(`delete from system_events where at < now() - make_interval(days => $1)`, [settings.eventRetentionDays])
  await q(`delete from worker_commands where created_at < now() - interval '7 days'`)
  await requeueStuckDeliveries()
}

/**
 * A run that outlasts its interval is skipped, not stacked: dialog polling, catalog joins and reports had no guard,
 * so a slow Telegram answer started a second copy that read the same rows and could send the same reply twice.
 */
function every(ms: number, fn: () => Promise<unknown>) {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await fn()
    } catch (err) {
      console.error('[worker] periodic task failed', errorText(err))
    } finally {
      running = false
    }
  }
  return setInterval(run, ms)
}

/**
 * The serverless tick steps aside only once it sees this worker's heartbeat, so a cycle already in progress (up to
 * 5 minutes) would keep using the same Telegram sessions next to the worker — the cause of AUTH_KEY_DUPLICATED.
 * Taking the tick's lock waits for that cycle and keeps new ones out for as long as the worker runs.
 */
async function waitForServerlessTick(lockClient: PoolClient) {
  const deadline = Date.now() + 6 * 60_000
  let announced = false
  while (Date.now() < deadline) {
    const { rows } = await lockClient.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [TICK_LOCK])
    if (rows[0].ok) return
    if (!announced) console.log('[worker] waiting for the running serverless cycle to finish')
    announced = true
    await sleep(3000)
  }
  console.warn('[worker] serverless cycle lock still held after 6 min — starting anyway')
}

async function main() {
  process.env.DATABASE_APP_NAME ??= 'tg-worker'
  assertEncryptionKey()
  if (!(await telegramConfiguredAnywhere())) console.warn('[worker] Telegram API ID / Hash not set (account, panel or env) — accounts cannot be authorized')
  if (!aiReady(await loadAiConfig())) console.warn('[worker] AI key not set (panel or env) — messages that pass filters will fail at AI stage')

  // Second guard besides the advisory lock: also works when the lock is unreliable (pooled connections).
  // The serverless tick is not a competitor: it steps aside as soon as this worker reports a heartbeat.
  const other = await q1<{ worker_id: string }>(
    `select worker_id from worker_heartbeats where worker_id <> $1 and worker_id <> $2 and last_seen_at > now() - interval '30 seconds' limit 1`,
    [WORKER_ID, SERVERLESS_WORKER_ID],
  )
  if (other) {
    console.error(`[worker] worker "${other.worker_id}" is already running — exiting to avoid duplicate Telegram connections`)
    process.exit(1)
  }
  const lockClient = await getPool().connect()
  // An idle-session timeout on this long-held connection was an unhandled 'error' event that killed the whole worker.
  lockClient.on('error', (err) => console.error('[worker] lock connection error', errorText(err)))
  let { rows } = await lockClient.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK_KEY])
  if (!rows[0].ok) {
    // No live worker sent a heartbeat (checked above), so the holder is a dead session left by a crash or a
    // VPS reboot; Postgres may keep it for hours until TCP keepalive notices. Free it instead of staying down.
    const killed = await q<{ ok: boolean }>(
      `select pg_terminate_backend(pid) as ok from pg_locks
        where locktype = 'advisory' and classid = 0 and objid = $1 and objsubid = 1 and pid <> pg_backend_pid()`,
      [LOCK_KEY],
    ).catch((err) => {
      console.warn('[worker] could not free a stale lock', errorText(err))
      return []
    })
    if (killed.some((k) => k.ok)) {
      console.warn('[worker] freed a stale lock left by a previous run')
      await sleep(1000)
      ;({ rows } = await lockClient.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [LOCK_KEY]))
    }
  }
  if (!rows[0].ok) {
    console.error('[worker] another worker already holds the lock — exiting to avoid duplicate Telegram connections')
    process.exit(1)
  }

  // The heartbeat goes out first so new serverless cycles stop, then the one already running is waited out.
  await heartbeat(new Date()).catch(() => {})
  await waitForServerlessTick(lockClient)

  await loadSettings()
  const startedAt = new Date()
  // A cleanup is safe to repeat, so it goes back to the queue instead of failing for good.
  await q(`update worker_commands set status = 'pending' where status = 'running' and type = 'leave_all'`)
  await q(`update worker_commands set status = 'failed', error = 'Worker перезапущен во время выполнения', payload = '{}'::jsonb
           where status = 'running'`)
  await q(`update processing_results set status = 'pending', locked_at = null where status = 'processing'`)
  const released = await releaseInterruptedImports().catch((err) => {
    console.error('[worker] could not release interrupted imports', errorText(err))
    return 0
  })
  if (released) console.log(`[worker] account import: ${released} interrupted transfer(s) returned to the queue`)
  // Login state lives in the database, so code/2FA steps survive a restart; only stale attempts are expired.
  await expirePendingAuth()

  await heartbeat(startedAt)
  await logEvent({ level: 'info', type: 'processing_started', summary: `Telegram Worker запущен (${WORKER_ID})` })
  // Not awaited: with unreachable Telegram servers a connect can hang, and everything below (the bot's HTTPS polling,
  // reports, delivery) works without MTProto and must not wait for it.
  void telegram.reconcile().catch((err) => console.error('[worker] initial reconcile failed', errorText(err)))

  const timers = [
    every(15_000, () => heartbeat(startedAt)),
    every(60_000, () => lockClient.query('select 1')),
    every(20_000, async () => {
      await loadSettings()
      await telegram.reconcile()
    }),
    every(10 * 60_000, housekeeping),
    every(20_000, createNodeWatcher()),
    every(60_000, expirePendingAuth),
    every(60_000, () => reconcileCatalog(telegram.clients, settings, Date.now() + 50_000)),
    every(5_000, async () => {
      // A /report command can take longer than the interval; a second poll would re-read the same offset.
      if (pollingBots) return
      pollingBots = true
      try {
        await pollBotUpdates()
      } finally {
        pollingBots = false
      }
    }),
    every(60_000, () => runReports(settings)),
    // Own timer: a slow or stuck step of the common reports must never hold back the views snapshots and the daily views report.
    every(60_000, () => runNcViewsJobs(settings, telegram.clients)),
    every(30_000, async () => {
      // The serverless tick ran this, the worker did not: lead handoff in chats only worked without a VPS.
      if (redirecting) return
      redirecting = true
      try {
        const r = await pollChatReplies(telegram.clients, { deadline: Date.now() + 25_000 })
        for (const e of r.errors) console.error('[worker] chat replies', e)
      } finally {
        redirecting = false
      }
    }),
    every(5 * 60_000, () => scheduleSpamChecks()),
    every(30_000, async () => {
      if (neurocommenting) return
      neurocommenting = true
      try {
        const r = await runNeurocommenting(telegram.clients, { deadline: Date.now() + 120_000, delayMs: settings.telegramRequestDelayMs ?? 350 })
        for (const e of r.errors) console.error('[worker] neurocommenting', e)
      } finally {
        neurocommenting = false
      }
    }),
    every(30_000, async () => {
      const r = await pollConversations(telegram.clients, { deadline: Date.now() + 25_000 })
      for (const e of r.errors) console.error('[worker] dialog poll', e)
    }),
    every(30_000, async () => {
      if (provoking) return
      provoking = true
      try {
        const r = await runProvocations(telegram.clients, { deadline: Date.now() + 25_000 })
        for (const e of r.errors) console.error('[worker] provocations', e)
      } finally {
        provoking = false
      }
    }),
    every(30_000, async () => {
      if (boosting) return
      boosting = true
      try {
        const r = await runBoost(telegram.clients, { deadline: Date.now() + 25_000 })
        for (const e of r.errors) console.error('[worker] boost', e)
      } finally {
        boosting = false
      }
    }),
    every(30_000, async () => {
      // Each attempt already has its own Telegram deadline; this only guards against a hang somewhere it does not cover.
      if (importing && Date.now() - importStartedAt < 8 * 60_000) return
      if (importing) console.error('[worker] account import: previous run hung for 8 min — abandoning it')
      const run = ++importRun
      importing = true
      importStartedAt = Date.now()
      try {
        const r = await runAccountImport()
        if (r.imported) console.log('[worker] account import: 1 account moved onto a node')
        if (r.error) console.error('[worker] account import', r.error)
      } finally {
        if (run === importRun) importing = false
      }
    }),
    every(60_000, async () => {
      if (chatting) return
      chatting = true
      try {
        const r = await runChatActivity(telegram.clients, { deadline: Date.now() + 50_000 })
        if (r.sent) console.log(`[worker] chat activity: ${r.sent} line(s) sent`)
        for (const e of r.errors) console.error('[worker] chat activity', e)
      } finally {
        chatting = false
      }
    }),
    every(20_000, async () => {
      if (growing) return
      growing = true
      try {
        const r = await runGrowth(telegram.clients, { deadline: Date.now() + 18_000 })
        for (const e of r.errors) console.error('[worker] growth', e)
      } finally {
        growing = false
      }
    }),
    // every() already skips a run while the previous one is still going.
    every(30_000, async () => {
      const r = await runChannelRepost(telegram.clients, { deadline: Date.now() + 90_000 })
      if (r.planned || r.sent) console.log(`[worker] repost: planned ${r.planned}, forwarded ${r.sent}`)
      for (const e of r.errors) console.error('[worker] repost', e)
    }),
  ]

  void listen()
void commandLoop()
for (let i = 0; i < BULK_CONCURRENCY; i++) void bulkLoop()
void queueLoop()
  void deliveryLoop()

  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`[worker] ${signal} received, shutting down`)
    timers.forEach(clearInterval)
    wakeQueue()
    wakeCommands()
    const deadline = Date.now() + 20_000
    while (inFlight > 0 && Date.now() < deadline) await sleep(200)
    await telegram.shutdown()
    // A clean stop frees the slot immediately so a restarted worker is not blocked by the heartbeat guard.
    await q(`update worker_heartbeats set last_seen_at = now() - interval '1 minute' where worker_id = $1`, [WORKER_ID]).catch(() => {})
    lockClient.release()
    await getPool().end().catch(() => {})
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error('[worker] fatal', err)
  process.exit(1)
})
