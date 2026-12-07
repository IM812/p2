import { limitAi } from '../pipeline/limit'
import { processMessage } from '../pipeline/process'
import { getPool, q, q1 } from '../server/db'
import { prefilterBatch, sqlPipelineStore } from '../server/pipeline-store'
import type { AppSettings, ID } from '../types'
import { aiReady, configuredAi, loadAiConfig } from './ai-runner'
import { pollBotUpdates } from './bot-updates'
import { drainCommands } from './commands'
import { pollConversations } from './conversations'
import { pollChatReplies } from './redirect'
import { deliverPending, requeueStuckDeliveries } from './delivery'
import { errorText, logEvent, setAccountState } from './events'
import { runGrowth } from './growth'
import { runNeurocommenting } from './neurocomment'
import { runChatActivity } from './chat-activity'
import { runProvocations } from './provocations'
import { runBoost } from './boost'
import { runReports } from './reports'
import { telegramConfiguredAnywhere } from './secrets'
import { expirePendingAuth } from './tg-auth'
import { accountsDueForCatalog, reconcileAccount } from './tg-catalog'
import { READING_ROLES_SQL } from './tg-chats'
import { type ClientProvider, ephemeralClients } from './tg-client'
import { pollAccount } from './tg-poll'
import { scheduleSpamChecks } from './tg-tools'

export const SERVERLESS_WORKER_ID = 'vercel-serverless'
export const TICK_LOCK = 815_204_772

/** A dedicated VPS worker holds live connections; the serverless tick then stays out of the way. */
export async function externalWorkerOnline() {
  const row = await q1<{ n: number }>(
    `select count(*)::int as n from worker_heartbeats where worker_id <> $1 and last_seen_at > now() - interval '45 seconds'`,
    [SERVERLESS_WORKER_ID],
  )
  return (row?.n ?? 0) > 0
}

/** One connection per account per tick, shared by commands, polling and delivery. */
function cachedClients() {
  const open = new Map<ID, Awaited<ReturnType<ClientProvider>>>()
  const provider: ClientProvider = async (accountId) => {
    let h = open.get(accountId)
    if (!h) {
      h = await ephemeralClients(accountId)
      open.set(accountId, h)
    }
    return { client: h.client, release: async () => {} }
  }
  const closeAll = async () => {
    for (const h of open.values()) await h.release().catch(() => {})
    open.clear()
  }
  return { provider, closeAll }
}

/** Runs pending admin commands right away (login code, 2FA, chat sync) when no VPS worker is online. */
export async function runCommandsInline(budgetMs = 45_000) {
  if (await externalWorkerOnline()) return 0
  const { provider, closeAll } = cachedClients()
  try {
    return await drainCommands(provider, Date.now() + budgetMs)
  } finally {
    await closeAll()
  }
}

/**
 * A live scheduler owns the full cycle. Panel cycles used to grab the same lock every 30 s, so every cron call
 * answered 'busy' while a tab (or the v0 preview) was open — and the panel's 45 s budget left AI processing no time.
 */
const CRON_FRESH_MS = 15 * 60_000
const PREFILTER_BATCH = 400

async function schedulerAlive() {
  const row = await q1<{ at: string | null }>(`select info->>'lastCronAt' as at from worker_heartbeats where worker_id = $1`, [SERVERLESS_WORKER_ID])
  return !!row?.at && Date.now() - new Date(row.at).getTime() < CRON_FRESH_MS
}

export interface TickResult {
  mode: 'serverless' | 'external' | 'busy' | 'scheduled'
  commands?: number
  accounts?: number
  stored?: number
  processed?: number
  delivered?: number
  errors?: string[]
  tookMs?: number
}

/**
 * A scheduler call counts the moment it arrives. Writing it only after a finished cycle made the panel report a dead
 * scheduler: calls that hit a running cycle answer 'busy', and a cycle itself lasts up to 4 minutes.
 */
async function markSchedulerCall() {
  await q(
    `insert into worker_heartbeats (worker_id, started_at, last_seen_at, info)
     values ($1, now(), now(), jsonb_build_object('mode', 'serverless', 'lastCronAt', $2::text))
     on conflict (worker_id) do update set info = worker_heartbeats.info || jsonb_build_object('lastCronAt', $2::text)`,
    [SERVERLESS_WORKER_ID, new Date().toISOString()],
  )
}

export async function runTick(budgetMs = 50_000, source: 'cron' | 'panel' = 'panel'): Promise<TickResult> {
  const started = Date.now()
  const deadline = started + budgetMs
  if (source === 'cron') await markSchedulerCall().catch(() => {})
  if (await externalWorkerOnline()) return { mode: 'external' }
  // With a live scheduler the panel only runs admin commands (login codes, chat sync) so the UI stays responsive.
  if (source === 'panel' && (await schedulerAlive())) {
    return { mode: 'scheduled', commands: await runCommandsInline(Math.min(20_000, budgetMs)), tookMs: Date.now() - started }
  }

  const lock = await getPool().connect()
  let locked = false
  const { provider, closeAll } = cachedClients()
  const errors: string[] = []
  const result: TickResult = { mode: 'serverless', commands: 0, accounts: 0, stored: 0, processed: 0, delivered: 0 }
  try {
    locked = (await lock.query<{ ok: boolean }>('select pg_try_advisory_lock($1) as ok', [TICK_LOCK])).rows[0].ok
    await touchHeartbeat().catch(() => {})
    if (!locked) return { mode: 'busy' }
    const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))!.data

    await expirePendingAuth()
    await requeueStuckDeliveries()
    await q(`update processing_results set status = 'pending', locked_at = null where status = 'processing' and locked_at < now() - interval '5 minutes'`)

    // Keyword rejection runs first in its own slice: later phases regularly used up the budget and whole ticks
    // processed nothing while the queue grew past 80 000 messages.
    const prefilterUntil = Date.now() + Math.min(20_000, Math.max(6_000, budgetMs * 0.12))
    while (Date.now() < prefilterUntil) {
      const batch = await prefilterBatch(PREFILTER_BATCH).catch((err) => {
        errors.push(`Предфильтр: ${errorText(err)}`)
        return null
      })
      if (!batch) break
      result.processed! += batch.rejected
      if (batch.survivors.length) {
        // Survivors stay claimed; they are few, so they go through the full pipeline right away.
        const ai = limitAi(configuredAi, Math.max(1, Math.min(settings.processingConcurrency ?? 8, 16)))
        await Promise.all(batch.survivors.map((id) => processMessage(id, sqlPipelineStore, ai).catch((err) => errors.push(errorText(err)))))
        result.processed! += batch.survivors.length
      }
      if (batch.rejected + batch.survivors.length < PREFILTER_BATCH) break
    }

    await scheduleSpamChecks().catch((err) => errors.push(`@SpamBot: ${errorText(err)}`))
    // Commands get a bounded slice: draining them up to the deadline used to leave reading and neurocommenting nothing.
    result.commands = await drainCommands(provider, Math.min(deadline - 30_000, started + budgetMs * 0.2))

    // Neurocommenting goes before chat reading: with hundreds of catalog chats the 45 s panel cycle ran out of time
    // before reaching it, so channels went unscanned for hours with no error. Scanning a channel is one request.
    // Filters/AI always keep at least 30 % of the budget: before this, neurocommenting and reading could take
    // everything up to processUntil, and short panel cycles stored messages but processed none.
    const tail = Math.max(12_000, budgetMs * 0.2)
    const processMin = budgetMs * 0.3
    const neuroSlice = Math.min(60_000, Math.max(25_000, budgetMs * 0.25))
    const neuro = await runNeurocommenting(provider, {
      deadline: Math.min(deadline - 15_000, Date.now() + neuroSlice, started + budgetMs * 0.35),
      delayMs: settings.telegramRequestDelayMs ?? 350,
    }).catch((err) => {
      errors.push(`Нейрокомментинг: ${errorText(err)}`)
      return null
    })
    if (neuro) errors.push(...neuro.errors)

    const accounts = await q<{ id: ID; status: string }>(
      `select id, status from telegram_accounts where session_encrypted is not null and status in ('active','connecting','error')
       order by (role in ${READING_ROLES_SQL}) desc, last_activity_at nulls first`,
    )
    // Reading 200+ chats used to eat the whole budget and left AI a few seconds per cycle, so the queue only grew.
    // Each phase has its own slice: reading ≤ 30 % of the budget, then processing until ~20 % of it remains.
    const pollUntil = Math.min(Date.now() + budgetMs * 0.3, deadline - tail - processMin)
    for (const a of accounts) {
      if (Date.now() > pollUntil) break
      try {
        const { client } = await provider(a.id)
        if (a.status !== 'active') await setAccountState(a.id, 'active', null)
        result.stored! += await pollAccount(client, a.id, pollUntil)
        result.accounts!++
      } catch (err) {
        errors.push(`Аккаунт ${a.id.slice(0, 8)}: ${errorText(err)}`)
      }
    }

    await touchHeartbeat().catch(() => {})
    await pollBotUpdates().catch((err) => errors.push(`Бот: ${errorText(err)}`))

    // Joins get their own slice before AI: with a deep processing queue, AI and growth used the whole budget and the
    // catalog step after them found the deadline already gone, so no account joined anything for hours and chat-author
    // invites had no source messages at all.
    const catalogSlice = Math.min(30_000, Math.max(8_000, budgetMs * 0.1))
    await reconcileCatalog(provider, settings, Math.min(deadline - tail, Date.now() + catalogSlice), errors)

    const processUntil = deadline - tail
    const aiConcurrency = Math.max(1, Math.min(settings.processingConcurrency ?? 8, 16))
    // processingConcurrency limits AI calls only; the filter stage is database-bound, so batches run wider.
    const ai = limitAi(configuredAi, aiConcurrency)
    const concurrency = Math.min(32, aiConcurrency * 4)
    while (Date.now() < processUntil) {
      const pre = await prefilterBatch(PREFILTER_BATCH).catch((err) => {
        errors.push(`Предфильтр: ${errorText(err)}`)
        return null
      })
      if (pre && pre.rejected + pre.survivors.length > 0) {
        result.processed! += pre.rejected + pre.survivors.length
        await Promise.all(pre.survivors.map((id) => processMessage(id, sqlPipelineStore, ai).catch((err) => errors.push(errorText(err)))))
        continue
      }
      // Operator 👍 and AI № 2 retries (ai1 already decided) go first, then the freshest messages: a lead is worth most while it is new.
      const claimed = await q<{ message_id: ID }>(
        `update processing_results set status = 'processing', locked_at = now(), updated_at = now()
         where message_id in (select message_id from processing_results where status = 'pending' and next_attempt_at <= now()
                              order by (ai1 is not null) desc, next_attempt_at desc for update skip locked limit $1)
         returning message_id`,
        [concurrency],
      )
      if (!claimed.length) break
      await Promise.all(claimed.map(({ message_id }) => processMessage(message_id, sqlPipelineStore, ai).catch((err) => errors.push(errorText(err)))))
      result.processed! += claimed.length
    }

    // Right after processing and before delivery: a lead found in a base must be closed before its reply goes out.
    const growth = await runGrowth(provider, { deadline: Math.min(deadline - 10_000, Date.now() + Math.max(8_000, budgetMs * 0.15)) }).catch((err) => {
      errors.push(`Лиды и инвайт: ${errorText(err)}`)
      return null
    })
    if (growth) errors.push(...growth.errors)

    await reconcileCatalog(provider, settings, deadline - 9_000, errors)
    const dialogs = await pollConversations(provider, { deadline: deadline - 7_000 })
    errors.push(...dialogs.errors)
    const chatReplies = await pollChatReplies(provider, { deadline: deadline - 6_000 }).catch((err) => {
      errors.push(`Передача лидов: ${errorText(err)}`)
      return null
    })
    if (chatReplies) errors.push(...chatReplies.errors)
    const provocations = await runProvocations(provider, { deadline: deadline - 4_000 }).catch((err) => {
      errors.push(`Провокатор: ${errorText(err)}`)
      return null
    })
    if (provocations) errors.push(...provocations.errors)
    const boost = await runBoost(provider, { deadline: Math.min(deadline - 3_800, Date.now() + 15_000) }).catch((err) => {
      errors.push(`Раскачка: ${errorText(err)}`)
      return null
    })
    if (boost) errors.push(...boost.errors)
    const activity = await runChatActivity(provider, { deadline: Math.min(deadline - 3_500, Date.now() + 25_000) }).catch((err) => {
      errors.push(`Общение в чатах: ${errorText(err)}`)
      return null
    })
    if (activity) errors.push(...activity.errors)
    result.delivered = await deliverPending(provider, { deadline: deadline - 3_000, delayMs: settings.telegramRequestDelayMs ?? 350 })

    await runReports(settings, provider).catch((err) => errors.push(`Отчёты: ${errorText(err)}`))
    if (new Date().getMinutes() % 10 === 0) await housekeeping(settings)
  } catch (err) {
    errors.push(errorText(err))
    await logEvent({ level: 'error', type: 'processing_error', summary: `Цикл обработки прерван: ${errorText(err)}` })
  } finally {
    await closeAll()
    if (locked) await lock.query('select pg_advisory_unlock($1)', [TICK_LOCK]).catch(() => {})
    lock.release()
  }
  result.errors = errors
  result.tookMs = Date.now() - started
  await heartbeat(result, source).catch(() => {})
  return result
}

/** Catalog sync: refresh dialog lists on the configured interval and perform spaced-out joins. */
export async function reconcileCatalog(provider: ClientProvider, settings: AppSettings, deadline: number, errors: string[] = []) {
  const due = await accountsDueForCatalog(settings.chatSyncIntervalMinutes ?? 30)
  // Two passes: a join is one request per account, a dialog sync can take many seconds. Syncing first let one slow
  // account consume the slice while every other account's joins waited.
  for (const syncDialogs of [false, true]) {
    for (const a of due) {
      if (Date.now() > deadline) return
      if (syncDialogs && !a.sync) continue
      try {
        const { client } = await provider(a.id)
        await reconcileAccount(client, a.id, { syncDialogs, settings, deadline })
      } catch (err) {
        errors.push(`Каталог, аккаунт ${a.id.slice(0, 8)}: ${errorText(err)}`)
      }
    }
  }
}

async function housekeeping(settings: AppSettings) {
  await q(`delete from incoming_messages m where m.received_at < now() - make_interval(days => $1)
           and not exists (select 1 from applications a where a.message_id = m.id)`, [settings.messageRetentionDays])
  await q(`delete from system_events where at < now() - make_interval(days => $1)`, [settings.eventRetentionDays])
  await q(`delete from worker_commands where created_at < now() - interval '7 days'`)
}

/** Marks the serverless worker alive without overwriting the last full report, so long ticks don't read as offline. */
async function touchHeartbeat() {
  await q(
    `insert into worker_heartbeats (worker_id, started_at, last_seen_at, info) values ($1, now(), now(), '{"mode":"serverless"}'::jsonb)
     on conflict (worker_id) do update set last_seen_at = now()`,
    [SERVERLESS_WORKER_ID],
  )
}

async function heartbeat(r: TickResult, source: 'cron' | 'panel') {
  const [depth, ai, tg, monitored] = await Promise.all([
    q1<{ n: number }>(`select count(*)::int as n from processing_results where status in ('pending','processing')`),
    loadAiConfig(),
    telegramConfiguredAnywhere(),
    q1<{ n: number }>(`select count(*)::int as n from telegram_chats where status = 'active'`),
  ])
  await q(
    `insert into worker_heartbeats (worker_id, started_at, last_seen_at, info) values ($1, now(), now(), $2::jsonb)
     on conflict (worker_id) do update set last_seen_at = now(),
       info = excluded.info || case when excluded.info ? 'lastCronAt' then '{}'::jsonb
                                    else jsonb_build_object('lastCronAt', worker_heartbeats.info->'lastCronAt') end`,
    [
      SERVERLESS_WORKER_ID,
      JSON.stringify({
        mode: 'serverless',
        telegramConfigured: !!tg,
        aiConfigured: aiReady(ai),
        defaultProxy: process.env.TELEGRAM_PROXY ? 'TELEGRAM_PROXY' : null,
        connectedAccounts: r.accounts ?? 0,
        monitoredChats: monitored?.n ?? 0,
        queueDepth: depth?.n ?? 0,
        lastTick: { tookMs: r.tookMs, stored: r.stored, processed: r.processed, delivered: r.delivered, errors: r.errors?.slice(0, 5) },
        // Panel-driven cycles stop when the tab closes; only scheduler runs prove processing continues on its own.
        ...(source === 'cron' ? { lastCronAt: new Date().toISOString() } : {}),
      }),
    ],
  )
}
