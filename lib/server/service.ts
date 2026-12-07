import 'server-only'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import {
  type AccountView,
  type DataService,
  type EventView,
  type FunnelStats,
  type MessageView,
  type SeriesPoint,
  ServiceError,
} from '../api/service'
import { AI_TASKS, type TaskModels } from '../ai-tasks'
import { describeSchedule, isTime, normalizeChatActivity, normalizeDialog, normalizeReplyRules, normalizeSchedule } from '../category-settings'
import { formatDay } from '../format'
import { ProxyParseError, parseProxyUrl } from '../telegram-proxy'
import type { AppSettings, ApplicationStatus, EventLevel, EventType, ID, Period } from '../types'
import { ACCOUNT_ROLES } from '../types'
import { q, q1, tx, type Queryable } from './db'
import {
  ACCOUNT_SELECT,
  CATEGORY_VIEW_SELECT,
  CHAT_FROM,
  CHAT_SELECT,
  EVENT_FROM,
  EVENT_SELECT,
  MESSAGE_FROM,
  MESSAGE_SELECT,
  mapAccount,
  mapCategoryView,
  mapChat,
  mapEvent,
  mapMessage,
  mapPrompt,
  mapRule,
  PROMPT_SELECT,
} from './mappers'
import { isAdminAuthConfigured } from './admin-auth'
import { agentStatus, agentToken } from './local-agent'
import { catalogService } from './catalog-service'
import { neurocommentService } from './neurocomment-service'
import { adminService } from './admin-service'
import { currentAdminName } from './admin-context'
import { guardService } from './guard-service'
import { nodesService } from './nodes-service'
import { boostService } from './boost-service'
import { repostService } from './repost-service'
import { engagementService } from './engagement-service'
import { growthService } from './growth-service'
import { qualityService } from './quality-service'
import { insightsService } from './insights-service'
import { lolzService } from './lolz-service'
import type { AiModelsView, IntegrationsStatus, SetupStep } from '../api/service'
import { aiProblem, aiReady, loadAiConfig, writeReply } from '../runtime/ai-runner'
import { fillReply } from '../runtime/delivery'
import { balanceError, localDayStart, localMonthStart, snapshotBalance, usageSince } from '../runtime/ai-usage'
import { runReportsNow, sendTestReport } from '../runtime/reports'
import { BOT_TOKEN_RE, botSend, CHAT_ID_RE } from '../runtime/bot'
import { addBot, botForCategory, listBotRows, tryDecryptToken, UNDECRYPTABLE_BOT_TOKEN } from '../runtime/bots'
import { assertEncryptionKey, encryptSession } from '../runtime/crypto'
import { accountCredentials, BUILTIN_TELEGRAM_CREDENTIALS, getSecret, mask, setSecret, telegramCredentials } from '../runtime/secrets'
import { fetchMyTelegramApp, parseWebProxy, sendMyTelegramCode } from '../runtime/my-telegram'
import { importSessionString, qrLoginStep } from '../runtime/tg-auth'
import { REVOKED } from '../runtime/tg-client'
import { errorText, telegramErrorCode } from '../runtime/events'
import { parseChatLink } from '../runtime/tg-chats'
import { runTick } from '../runtime/tick'
import { clearPipelineCache } from './pipeline-store'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Builds a WHERE clause with `?` placeholders converted to numbered parameters. */
class Where {
  parts: string[] = []
  constructor(public params: unknown[] = []) {}
  add(fragment: string, ...values: unknown[]) {
    let i = 0
    this.parts.push(fragment.replace(/\?/g, () => {
      this.params.push(values[i++])
      return `$${this.params.length}`
    }))
    return this
  }
  sql(prefix = 'where') {
    return this.parts.length ? `${prefix} ${this.parts.join(' and ')}` : ''
  }
}

function assertId(id: unknown, what = 'Объект'): asserts id is string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError(`${what} не найден`)
}

function pageArgs(page = 1, pageSize = 25) {
  const size = Math.min(Math.max(1, Math.floor(pageSize)), 200)
  const p = Math.max(1, Math.floor(page))
  return { page: p, pageSize: size, offset: (p - 1) * size }
}

async function getSettingsRow(client?: Queryable) {
  const row = await q1<{ data: AppSettings }>('select data from app_settings where id = 1', [], client)
  if (!row) throw new ServiceError('Настройки не найдены: выполните миграции базы данных')
  return row.data
}

async function logEvent(
  e: { level: EventLevel; type: EventType; accountId?: ID | null; chatId?: ID | null; categoryId?: ID | null; summary: string; details?: unknown },
  client?: Queryable,
) {
  await q(
    `insert into system_events (level, type, account_id, chat_id, category_id, summary, details)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [e.level, e.type, e.accountId ?? null, e.chatId ?? null, e.categoryId ?? null, e.summary, e.details ? JSON.stringify(e.details) : null],
    client,
  )
}

async function logCategoryChange(categoryId: ID, summary: string, client?: Queryable) {
  await q('insert into category_changes (category_id, author, summary) values ($1, $2, $3)', [categoryId, currentAdminName(), summary], client)
}

type CommandType = 'send_code' | 'resend_code' | 'sign_in' | 'check_password' | 'sync_chats' | 'reload' | 'logout' | 'join_chat' | 'leave_chat' | 'fetch_service_messages'

async function enqueueCommand(type: CommandType, accountId: ID | null, payload: Record<string, unknown> = {}, client?: Queryable) {
  await q('insert into worker_commands (type, account_id, payload) values ($1, $2, $3::jsonb)', [type, accountId, JSON.stringify(payload)], client)
  await q(`select pg_notify('worker_commands', $1)`, [type], client)
}

async function periodSince(period: Period, tz: string): Promise<Date> {
  const days = period === 'today' ? 1 : period === '7d' ? 7 : 30
  const row = await q1<{ since: Date }>(
    `select (date_trunc('day', now() at time zone $1) - make_interval(days => $2 - 1)) at time zone $1 as since`,
    [tz, days],
  )
  return row!.since
}

async function computeActivity(filter: { accountId?: ID; categoryId?: ID; chatId?: ID }, period: Period) {
  const settings = await getSettingsRow()
  const tz = settings.timezone
  const since = await periodSince(period, tz)
  const unit = period === 'today' ? 'hour' : 'day'

  const scope = (w: Where) => {
    if (filter.accountId) w.add('m.account_id = ?', filter.accountId)
    if (filter.categoryId) w.add('m.category_id = ?', filter.categoryId)
    if (filter.chatId) w.add('m.chat_id = ?', filter.chatId)
    return w
  }

  const fw = scope(new Where().add('m.received_at >= ?', since))
  const funnelRow = await q1<Record<string, number>>(
    `select count(*)::int as received,
       count(*) filter (where r.filter_passed)::int as passed_filter,
       count(*) filter (where r.ai2 is not null or r.failed_stage in ('ai2','application'))::int as passed_ai1,
       count(*) filter (where r.outcome = 'application')::int as applications,
       count(*) filter (where r.outcome = 'error')::int as errors
     from incoming_messages m join processing_results r on r.message_id = m.id ${fw.sql()}`,
    fw.params,
  )
  const funnel: FunnelStats = {
    received: funnelRow?.received ?? 0,
    passedFilter: funnelRow?.passed_filter ?? 0,
    passedAi1: funnelRow?.passed_ai1 ?? 0,
    applications: funnelRow?.applications ?? 0,
    errors: funnelRow?.errors ?? 0,
  }

  const sw = scope(new Where([since, tz, unit]).add('m.received_at >= $1'))
  const rows = await q<{ key: string; received: number; passed_filter: number; applications: number }>(
    `with b as (
       select generate_series(date_trunc($3, $1::timestamptz at time zone $2), date_trunc($3, now() at time zone $2), ('1 ' || $3)::interval) as bucket
     )
     select to_char(b.bucket, 'YYYY-MM-DD"T"HH24') as key,
       count(m.id)::int as received,
       count(m.id) filter (where r.filter_passed)::int as passed_filter,
       count(m.id) filter (where r.outcome = 'application')::int as applications
     from b
     left join incoming_messages m on date_trunc($3, m.received_at at time zone $2) = b.bucket ${sw.sql('and')}
     left join processing_results r on r.message_id = m.id
     group by b.bucket order by b.bucket`,
    sw.params,
  )
  const series: SeriesPoint[] = rows.map((r) => ({
    key: r.key,
    label: unit === 'hour' ? `${r.key.slice(11, 13)}:00` : formatDay(new Date(`${r.key.slice(0, 10)}T12:00:00Z`)),
    received: r.received,
    passedFilter: r.passed_filter,
    applications: r.applications,
  }))
  return { funnel, series, since }
}

async function validWorkCategory(categoryId: unknown, client?: Queryable): Promise<ID | null> {
  if (categoryId === null || categoryId === '') return null
  assertId(categoryId, 'Категория')
  if (!(await q1('select 1 from categories where id = $1', [categoryId], client))) throw new ServiceError('Категория не найдена', 'workCategoryId')
  return categoryId
}

async function accountView(id: ID, client?: Queryable): Promise<AccountView> {
  assertId(id, 'Аккаунт')
  const row = await q1(`select ${ACCOUNT_SELECT} from telegram_accounts a where a.id = $1`, [id], client)
  if (!row) throw new ServiceError('Аккаунт не найден')
  return mapAccount(row)
}

async function chatView(id: ID) {
  assertId(id, 'Чат')
  const row = await q1(`select ${CHAT_SELECT} from ${CHAT_FROM} where c.id = $1`, [id])
  if (!row) throw new ServiceError('Чат не найден')
  return mapChat(row)
}

async function categoryView(id: ID, client?: Queryable) {
  assertId(id, 'Категория')
  const row = await q1(`select ${CATEGORY_VIEW_SELECT} from categories cat where cat.id = $1`, [id], client)
  if (!row) throw new ServiceError('Категория не найдена')
  return mapCategoryView(row)
}

async function messagesWhere(where: Where, orderBy: string, limit: number, offset = 0): Promise<MessageView[]> {
  const rows = await q(
    `select ${MESSAGE_SELECT} from ${MESSAGE_FROM} ${where.sql()} order by ${orderBy} limit ${limit} offset ${offset}`,
    where.params,
  )
  return rows.map(mapMessage)
}

async function eventsWhere(where: Where, limit: number, offset = 0): Promise<EventView[]> {
  const rows = await q(`select ${EVENT_SELECT} from ${EVENT_FROM} ${where.sql()} order by e.at desc limit ${limit} offset ${offset}`, where.params)
  return rows.map(mapEvent)
}

function slugify(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
}

/** Empty → null (no own proxy). Otherwise must parse; stored as given so the user can re-read their link. */
/** Both empty → null (use shared credentials). Otherwise both must be valid values from my.telegram.org. */
function validateApiCredentials(apiId: unknown, apiHash: unknown) {
  const idText = String(apiId ?? '').trim()
  const hash = String(apiHash ?? '').trim()
  if (!idText && !hash) return null
  const id = Number(idText)
  if (!/^\d{1,10}$/.test(idText) || !Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) throw new ServiceError('API ID — это число из my.telegram.org', 'apiId')
  if (!/^[0-9a-f]{32}$/i.test(hash)) throw new ServiceError('API Hash — 32 символа (цифры и буквы a–f) из my.telegram.org', 'apiHash')
  return { apiId: id, apiHash: hash.toLowerCase() }
}

function validateProxy(input: string | null | undefined) {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  try {
    parseProxyUrl(raw)
  } catch (err) {
    throw new ServiceError(err instanceof ProxyParseError ? err.message : 'Некорректная ссылка прокси', 'proxyUrl')
  }
  return raw
}

function normalizePhone(phone: string) {
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 10 || digits.length > 15) throw new ServiceError('Введите номер в международном формате, например +7 999 123 45 67', 'phone')
  return { phone: `+${digits}`, masked: `+${digits.slice(0, 1)} ${digits.slice(1, 2)}•• ••• •• ${digits.slice(-2)}` }
}

/**
 * Phone and web proxy for my.telegram.org. An explicitly entered proxy wins; otherwise an existing account's own
 * SOCKS proxy is reused (an MTProxy cannot carry HTTPS, so it is skipped).
 */
async function apiCredentialsTarget(target: { phone?: string; accountId?: string; proxyUrl?: string } | null | undefined) {
  const explicit = String(target?.proxyUrl ?? '').trim()
  if (target?.accountId) {
    assertId(target.accountId, 'Аккаунт')
    const row = await q1<{ phone: string; proxy_url: string | null }>('select phone, proxy_url from telegram_accounts where id = $1', [target.accountId])
    if (!row) throw new ServiceError('Аккаунт не найден')
    // Without an explicitly entered proxy the request goes directly to the pinned Telegram IP, as with "VPN off".
    return { ...normalizePhone(row.phone), proxy: explicit ? parseWebProxy(explicit) : null }
  }
  return { ...normalizePhone(String(target?.phone ?? '')), proxy: explicit ? parseWebProxy(explicit) : null }
}

function defaultPrompts(name: string) {
  return {
    qualification: `Ты квалифицируешь сообщения из Telegram-чатов для категории «${name}».\n\nКатегория: {category}\nОписание: {category_description}\n\nРелевантно:\n1. …\n\nНерелевантно:\n1. …\n\nВерни relevant, confidence от 0 до 1 и краткое обоснование reason.`,
    routing: `Ты определяешь маршрут заявки по теме «${name}».\n\nВерни destination:\n- "private" — если автор просит написать в личные сообщения.\n- "chat" — если автор просит ответить в обсуждении.\n\nВ поле reason кратко объясни выбор.`,
  }
}

async function insertPrompt(client: PoolClient, categoryId: ID, stage: 'qualification' | 'routing', name: string, model: string, temperature: number, text: string, minConfidence: number) {
  const row = await q1<{ id: string }>(
    `insert into prompt_configurations (category_id, stage, name, model, temperature, system_prompt, min_confidence)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [categoryId, stage, name, model, temperature, text, minConfidence],
    client,
  )
  await q(
    `insert into prompt_versions (prompt_id, version, author, note, system_prompt, model, temperature) values ($1, 1, $2, $3, $4, $5, $6)`,
    [row!.id, currentAdminName(), 'Шаблон по умолчанию', text, model, temperature],
    client,
  )
}

const APPLICATION_STATUSES: ApplicationStatus[] = ['new', 'in_progress', 'done', 'dismissed']
const SETTINGS_KEYS: (keyof AppSettings)[] = [
  'workspaceName', 'timezone', 'processingConcurrency', 'telegramRequestDelayMs', 'aiProvider', 'defaultModel', 'taskModels',
  'aiTimeoutSeconds', 'messageRetentionDays', 'eventRetentionDays', 'notifyOnAccountError', 'notifyOnAiError',
  'notifyDailySummary', 'sessionTimeoutMinutes', 'aiBaseUrl', 'chatSyncIntervalMinutes', 'joinIntervalSeconds', 'autoRejoinKicked', 'joinsPaused', 'autoLeaveExtraChats',
  'reportBotId', 'alertsChatId', 'alertsTopicId', 'summaryChatId', 'summaryTopicId', 'summaryHour', 'summaryMorningHour', 'summaryCategoryReports', 'notifyOnSpamBlock', 'alertBalanceBelow', 'alertSilenceHours', 'alertNoApplicationsHours', 'alertLostChatsPerDay', 'notifyOnBotRemoved',
]
const MODEL_RE = /^[\w.:/@+-]{2,200}$/

async function integrationsStatus(): Promise<IntegrationsStatus> {
  const [tg, apiId, apiHash, ai, bots] = await Promise.all([
    telegramCredentials(),
    getSecret('telegram_api_id'),
    getSecret('telegram_api_hash'),
    loadAiConfig(),
    listBotRows().catch(() => []),
  ])
  const bot = bots[0] ?? null
  const botUsername = bot?.username || null
  const botProblem = bot ? ((await q1<{ last_error: string | null }>('select last_error from bots where id = $1', [bot.id]))?.last_error ?? null) : null
  let encryptionKeyConfigured = true
  try {
    assertEncryptionKey()
  } catch {
    encryptionKeyConfigured = false
  }
  return {
    telegram: tg
      ? { configured: true, source: tg.source, apiId: apiId?.value ?? null, apiHashMasked: apiHash ? mask(apiHash.value) : null }
      : { configured: true, source: 'builtin', apiId: String(BUILTIN_TELEGRAM_CREDENTIALS.apiId), apiHashMasked: mask(BUILTIN_TELEGRAM_CREDENTIALS.apiHash) },
    ai: {
      provider: ai.provider,
      baseUrl: ai.baseUrl,
      configured: aiReady(ai),
      keySource: ai.keySource,
      keyMasked: ai.apiKey ? mask(ai.apiKey) : null,
      problem: aiProblem(ai),
    },
    bot: { configured: !!bot, source: bot ? 'panel' : null, tokenMasked: bot ? mask(bot.token) : null, username: botUsername, problem: botProblem },
    encryptionKeyConfigured,
  }
}

let modelsCache: { key: string; at: number; view: AiModelsView } | null = null

export const serverService: DataService = {
  ...catalogService,
  ...qualityService,
  ...insightsService,
  ...lolzService,
  ...neurocommentService,
  ...guardService,
  ...nodesService,
  ...boostService,
  ...repostService,
  ...engagementService,
  ...growthService,
  ...adminService,
  async getSystemStatus() {
    const [workers, queue, commands] = await Promise.all([
      q(`select *, last_seen_at > now() - interval '45 seconds' as online from worker_heartbeats
         where last_seen_at > now() - interval '7 days' order by last_seen_at desc`),
      q1<{ pending: number; processing: number; failed24h: number }>(
        `select count(*) filter (where status = 'pending')::int as pending,
                count(*) filter (where status = 'processing')::int as processing,
                count(*) filter (where status = 'failed' and updated_at > now() - interval '24 hours')::int as "failed24h"
         from processing_results`,
      ),
      q1<{ n: number }>(`select count(*)::int as n from worker_commands where status in ('pending','running')`),
    ])
    return {
      database: { ok: true },
      adminAuthConfigured: isAdminAuthConfigured(),
      workers: workers.map((w) => ({
        workerId: w.worker_id,
        mode: w.info?.mode === 'serverless' ? ('serverless' as const) : ('vps' as const),
        // Serverless cycles run on demand (cron / open panel), so a few minutes of silence is normal.
        online: w.info?.mode === 'serverless' ? Date.now() - new Date(w.last_seen_at).getTime() < 5 * 60_000 : w.online,
        lastTick: w.info?.lastTick ?? null,
        startedAt: new Date(w.started_at).toISOString(),
        lastSeenAt: new Date(w.last_seen_at).toISOString(),
        telegramConfigured: !!w.info?.telegramConfigured,
        aiConfigured: !!w.info?.aiConfigured,
        defaultProxy: typeof w.info?.defaultProxy === 'string' ? w.info.defaultProxy : null,
        connectedAccounts: w.info?.connectedAccounts ?? 0,
        monitoredChats: w.info?.monitoredChats ?? 0,
        queueDepth: w.info?.queueDepth ?? 0,
        resources: w.info?.resources && typeof w.info.resources === 'object' ? w.info.resources : null,
      })),
      queue: queue ?? { pending: 0, processing: 0, failed24h: 0 },
      pendingCommands: commands?.n ?? 0,
    }
  },

  async getOverview(period) {
    const { funnel, series, since } = await computeActivity({}, period)
    const [infra, byCategory, accounts, recentErrors, recentEvents, recentApplications] = await Promise.all([
      q1<Record<string, number>>(
        `select (select count(*)::int from telegram_accounts) as accounts,
                (select count(*)::int from telegram_accounts where status = 'active') as active_accounts,
                (select count(*)::int from telegram_chats) as chats,
                (select count(*)::int from telegram_chats where status = 'active') as active_chats,
  (select count(*)::int from telegram_chats where status = 'pending') as pending_chats,
                (select count(*)::int from categories where status = 'active') as active_categories,
                (select count(*)::int from categories) as categories`,
      ),
      q<{ category_id: string; name: string; received: number; applications: number }>(
        `select cat.id as category_id, cat.name,
           (select count(*)::int from incoming_messages m where m.category_id = cat.id and m.received_at >= $1) as received,
           (select count(*)::int from applications ap where ap.category_id = cat.id and ap.created_at >= $1) as applications
         from categories cat order by received desc, cat.name`,
        [since],
      ),
      q(`select ${ACCOUNT_SELECT} from telegram_accounts a order by a.created_at`),
      eventsWhere(new Where().add(`e.level = 'error'`), 6),
      eventsWhere(new Where().add(`e.level <> 'error'`), 8),
      messagesWhere(new Where().add('ap.id is not null'), 'ap.created_at desc', 8),
    ])
    return {
      infra: {
        accounts: infra?.accounts ?? 0,
        activeAccounts: infra?.active_accounts ?? 0,
        chats: infra?.chats ?? 0,
        activeChats: infra?.active_chats ?? 0,
  pendingChats: infra?.pending_chats ?? 0,
        activeCategories: infra?.active_categories ?? 0,
        categories: infra?.categories ?? 0,
      },
      funnel,
      series,
      byCategory: byCategory.map((c) => ({ categoryId: c.category_id, name: c.name, received: c.received, applications: c.applications })),
      accounts: accounts.map(mapAccount),
      recentErrors,
      recentEvents,
      recentApplications,
    }
  },

  async getActivity(filter, period) {
    for (const id of [filter.accountId, filter.categoryId, filter.chatId]) if (id) assertId(id)
    const { funnel, series } = await computeActivity(filter, period)
    return { funnel, series }
  },

  async listAccounts() {
    const rows = await q(`select ${ACCOUNT_SELECT} from telegram_accounts a order by a.created_at`)
    return rows.map(mapAccount)
  },

  getAccount: (id) => accountView(id),

  async createAccount({ displayName, phone, proxyUrl, apiId, apiHash, workCategoryId }) {
    const name = String(displayName ?? '').trim()
    if (!name) throw new ServiceError('Укажите название аккаунта', 'displayName')
    const p = normalizePhone(String(phone ?? ''))
    const proxy = validateProxy(proxyUrl)
    const creds = validateApiCredentials(apiId, apiHash)
    return tx(async (client) => {
      const workCategory = await validWorkCategory(workCategoryId ?? null, client)
      const exists = await q1('select id from telegram_accounts where phone = $1', [p.phone], client)
      if (exists) throw new ServiceError('Аккаунт с этим номером уже добавлен', 'phone')
      const row = await q1<{ id: string }>(
        `insert into telegram_accounts (display_name, phone, phone_masked, status, proxy_url, api_id, api_hash_encrypted, work_category_id)
         values ($1, $2, $3, 'connecting', $4, $5, $6, $7) returning id`,
        [name, p.phone, p.masked, proxy, creds?.apiId ?? null, creds ? encryptSession(creds.apiHash) : null, workCategory],
        client,
      )
      await enqueueCommand('send_code', row!.id, {}, client)
      await logEvent({ level: 'info', type: 'settings_changed', accountId: row!.id, summary: `Добавлен аккаунт «${name}», запрошен код подтверждения` }, client)
      return accountView(row!.id, client)
    })
  },

  async importAccountSession({ displayName, session, phone, proxyUrl, apiId, apiHash, workCategoryId }) {
    const name = String(displayName ?? '').trim()
    if (!name) throw new ServiceError('Укажите название аккаунта', 'displayName')
    const sessionString = String(session ?? '').trim()
    if (!/^1[A-Za-z0-9+/=_-]{200,}$/.test(sessionString)) {
      throw new ServiceError('Это не похоже на строковую сессию GramJS/Telethon: она начинается с «1» и состоит из ~350 символов', 'session')
    }
    const given = String(phone ?? '').trim() ? normalizePhone(String(phone)) : null
    const proxy = validateProxy(proxyUrl)
    const creds = validateApiCredentials(apiId, apiHash)
    const provisional = given ?? { phone: `import-${randomUUID()}`, masked: 'по сессии' }
    const id = await tx(async (client) => {
      const workCategory = await validWorkCategory(workCategoryId ?? null, client)
      if (given && (await q1('select id from telegram_accounts where phone = $1', [given.phone], client))) throw new ServiceError('Аккаунт с этим номером уже добавлен', 'phone')
      const row = await q1<{ id: string }>(
        `insert into telegram_accounts (display_name, phone, phone_masked, status, proxy_url, api_id, api_hash_encrypted, work_category_id)
         values ($1, $2, $3, 'connecting', $4, $5, $6, $7) returning id`,
        [name, provisional.phone, provisional.masked, proxy, creds?.apiId ?? null, creds ? encryptSession(creds.apiHash) : null, workCategory],
        client,
      )
      return row!.id
    })
    try {
      const me = await importSessionString(id, sessionString)
      if (!given && me.phone) {
        const n = normalizePhone(me.phone)
        const dup = await q1('select id from telegram_accounts where phone = $1 and id <> $2', [n.phone, id])
        if (!dup) await q('update telegram_accounts set phone = $2, phone_masked = $3 where id = $1', [id, n.phone, n.masked])
      }
    } catch (err) {
      await q('delete from telegram_accounts where id = $1', [id]).catch(() => {})
      if (err instanceof ServiceError) throw err
      if ((err as { duplicate?: boolean }).duplicate) throw new ServiceError('Этот Telegram-аккаунт уже добавлен', 'session')
      const code = telegramErrorCode(err)
      if (code && REVOKED.has(code)) throw new ServiceError(`Сессия недействительна или отозвана Telegram (${code})`, 'session')
      throw new ServiceError(`Не удалось войти по сессии: ${errorText(err)}`, 'session')
    }
    await logEvent({ level: 'info', type: 'settings_changed', accountId: id, summary: `Аккаунт «${name}» добавлен по готовой сессии` })
    return accountView(id)
  },

  async getLocalAgent() {
    return { ...(await agentStatus()), token: agentToken() }
  },

  async requestApiCredentialsCode(target) {
    const p = await apiCredentialsTarget(target)
    const sent = await sendMyTelegramCode(p.phone, p.proxy)
    return { randomHash: sent.ticket, phoneMasked: p.masked, via: sent.via }
  },

  async fetchApiCredentials(target, randomHash, code) {
    const p = await apiCredentialsTarget(target)
    const ticket = String(randomHash ?? '').trim()
    const cleanCode = String(code ?? '').trim()
    if (!ticket || ticket.length > 8192) throw new ServiceError('Сначала запросите код', 'apiCode')
    if (!/^[\w-]{4,32}$/.test(cleanCode)) throw new ServiceError('Вставьте код из сообщения Telegram', 'apiCode')
    const app = await fetchMyTelegramApp(p.phone, ticket, cleanCode, p.proxy)
    if (target?.accountId) {
      const current = await accountCredentials(target.accountId)
      const same = current?.source === 'account' && current.apiId === app.apiId && current.apiHash === app.apiHash
      if (!same) await serverService.updateAccount(target.accountId, { apiId: String(app.apiId), apiHash: app.apiHash })
      await logEvent({
        level: 'info',
        type: 'settings_changed',
        accountId: target.accountId,
        summary: `API ID ${app.apiId} получен с my.telegram.org${app.created ? ' (приложение создано автоматически)' : ''}`,
      })
    }
    return { apiId: String(app.apiId), apiHash: app.apiHash, created: app.created }
  },

  async revealAccountApiCredentials(id) {
    assertId(id, 'Аккаунт')
    const creds = await accountCredentials(id)
    return creds?.source === 'account' ? { apiId: String(creds.apiId), apiHash: creds.apiHash } : null
  },

  async updateAccount(id, patch) {
    assertId(id, 'Аккаунт')
    if (patch.displayName !== undefined && !patch.displayName.trim()) throw new ServiceError('Название не может быть пустым', 'displayName')
    const proxyChanged = patch.proxyUrl !== undefined
    const proxy = proxyChanged ? validateProxy(patch.proxyUrl) : null
    const credsChanged = patch.apiId !== undefined || patch.apiHash !== undefined
    let creds: { apiId: number; apiHash: string } | null = null
    if (credsChanged && patch.apiId !== null) {
      const current = await accountCredentials(id)
      const keepHash = current?.source === 'account' ? current.apiHash : ''
      creds = validateApiCredentials(patch.apiId ?? current?.apiId, patch.apiHash || keepHash)
      if (!creds) throw new ServiceError('Укажите API ID и API Hash', 'apiId')
    }
    await tx(async (client) => {
      const categoryChanged = patch.workCategoryId !== undefined
      const workCategory = categoryChanged ? await validWorkCategory(patch.workCategoryId ?? null, client) : null
      if (patch.role !== undefined && !ACCOUNT_ROLES.includes(patch.role)) throw new ServiceError('Неизвестная роль', 'role')
      await q(
        `update telegram_accounts set display_name = coalesce($2, display_name), comment = coalesce($3, comment),
           proxy_url = case when $4 then $5 else proxy_url end,
           work_category_id = case when $6 then $7::uuid else work_category_id end, role = coalesce($8, role), updated_at = now() where id = $1`,
        [id, patch.displayName?.trim() ?? null, patch.comment ?? null, proxyChanged, proxy, categoryChanged, workCategory, patch.role ?? null],
        client,
      )
      if (credsChanged) {
        // A login started with the previous application cannot be finished with the new one.
        await q(
          `update telegram_accounts set api_id = $2, api_hash_encrypted = $3,
             auth_session_encrypted = null, auth_phone_code_hash = null, auth_started_at = null,
             status = case when status in ('code_required','password_required') then 'auth_required' else status end,
             updated_at = now() where id = $1`,
          [id, creds?.apiId ?? null, creds ? encryptSession(creds.apiHash) : null],
          client,
        )
        await logEvent({ level: 'info', type: 'settings_changed', accountId: id, summary: creds ? `Сохранён API ID ${creds.apiId} для аккаунта` : 'Аккаунт использует общий Telegram API из Настроек' }, client)
      }
      if (proxyChanged) {
        // The worker compares the effective proxy on reconcile and reconnects live clients through the new one.
        await enqueueCommand('reload', id, {}, client)
        await logEvent({ level: 'info', type: 'settings_changed', accountId: id, summary: proxy ? 'Изменён прокси аккаунта' : 'Прокси аккаунта удалён, используется прокси Worker по умолчанию' }, client)
      }
    })
    return accountView(id)
  },

  async setAccountProcessing(id, action) {
    const acc = await accountView(id)
    return tx(async (client) => {
      if (action === 'resume') {
        if (!acc.hasSession) throw new ServiceError('Сначала выполните авторизацию аккаунта в Telegram')
        await q(`update telegram_accounts set status = 'connecting', last_error = null, updated_at = now() where id = $1`, [id], client)
        await enqueueCommand('reload', id, {}, client)
      } else if (action === 'pause') {
        await q(`update telegram_accounts set status = 'paused', updated_at = now() where id = $1`, [id], client)
        await enqueueCommand('reload', id, {}, client)
      } else {
        await q(`update telegram_accounts set status = 'disconnected', updated_at = now() where id = $1`, [id], client)
        await q(`update telegram_chats set status = 'stopped', updated_at = now() where account_id = $1 and status = 'active'`, [id], client)
        await enqueueCommand('logout', id, {}, client)
      }
      await logEvent(
        {
          level: action === 'disconnect' ? 'warning' : 'info',
          type: action === 'resume' ? 'processing_started' : 'account_disconnected',
          accountId: id,
          summary: action === 'pause' ? 'Обработка приостановлена пользователем' : action === 'disconnect' ? 'Аккаунт отключён, сессия Telegram будет завершена' : 'Запрошено возобновление обработки',
        },
        client,
      )
      return accountView(id, client)
    })
  },

  async startAccountAuth(id) {
    await accountView(id)
    await tx(async (client) => {
      await q(`update telegram_accounts set status = 'connecting', last_error = null, updated_at = now() where id = $1`, [id], client)
      await enqueueCommand('send_code', id, {}, client)
    })
    return accountView(id)
  },

  async qrLogin(id, restart) {
    await accountView(id)
    return qrLoginStep(id, restart === true)
  },

  async resendAuthCode(id) {
    const acc = await accountView(id)
    if (acc.status !== 'code_required') return this.startAccountAuth(id)
    if (acc.authCode?.resendAt && new Date(acc.authCode.resendAt).getTime() > Date.now() + 1000) {
      throw new ServiceError('Telegram разрешит повторную отправку чуть позже')
    }
    await tx(async (client) => {
      await q(`update telegram_accounts set status = 'connecting', last_error = null, updated_at = now() where id = $1`, [id], client)
      await enqueueCommand('resend_code', id, {}, client)
    })
    return accountView(id)
  },

  async submitAuthCode(id, code) {
    const acc = await accountView(id)
    const clean = String(code ?? '').replace(/\D/g, '')
    if (clean.length < 4 || clean.length > 8) throw new ServiceError('Введите код из Telegram полностью', 'code')
    if (acc.status !== 'code_required') throw new ServiceError('Аккаунт не ожидает код. Запросите код повторно.')
    await tx(async (client) => {
      await q(`update telegram_accounts set status = 'connecting', last_error = null, updated_at = now() where id = $1`, [id], client)
      await enqueueCommand('sign_in', id, { code: clean }, client)
    })
    return accountView(id)
  },

  async submitAuthPassword(id, password) {
    const acc = await accountView(id)
    if (!password || typeof password !== 'string') throw new ServiceError('Введите пароль двухэтапной проверки', 'password')
    if (acc.status !== 'password_required') throw new ServiceError('Аккаунт не ожидает пароль 2FA')
    await tx(async (client) => {
      await q(`update telegram_accounts set status = 'connecting', last_error = null, updated_at = now() where id = $1`, [id], client)
      await enqueueCommand('check_password', id, { password }, client)
    })
    return accountView(id)
  },

  async syncAccountChats(id) {
    const acc = await accountView(id)
    if (!acc.hasSession) throw new ServiceError('Аккаунт не авторизован в Telegram')
    await enqueueCommand('sync_chats', id)
    return { queued: true }
  },

  async joinChat(accountId, link) {
    const acc = await accountView(accountId)
    if (!acc.hasSession) throw new ServiceError('Аккаунт не авторизован в Telegram')
    try {
      parseChatLink(String(link ?? ''))
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : 'Некорректная ссылка', 'link')
    }
    await enqueueCommand('join_chat', accountId, { link: String(link).trim() })
    return { queued: true }
  },

  async requestServiceMessages(accountId) {
    const acc = await accountView(accountId)
    if (!acc.hasSession) throw new ServiceError('Аккаунт не авторизован в Telegram — код прочитать нельзя')
    await enqueueCommand('fetch_service_messages', accountId)
    return { queued: true as const }
  },

  async listServiceMessages(accountId) {
    assertId(accountId, 'Аккаунт')
    const [messages, request] = await Promise.all([
      q<{ id: string; text: string; code: string | null; sentAt: Date }>(
        `select telegram_message_id::text as id, text, code, sent_at as "sentAt" from account_service_messages
         where account_id = $1 and sent_at > now() - interval '3 days' order by sent_at desc limit 20`,
        [accountId],
      ),
      q1<{ status: 'pending' | 'running' | 'done' | 'failed'; error: string | null; createdAt: Date; processedAt: Date | null }>(
        `select status, error, created_at as "createdAt", processed_at as "processedAt" from worker_commands
         where account_id = $1 and type = 'fetch_service_messages' order by created_at desc limit 1`,
        [accountId],
      ),
    ])
    return {
      messages: messages.map((m) => ({ ...m, sentAt: m.sentAt.toISOString() })),
      request: request
        ? { status: request.status, error: request.error, createdAt: request.createdAt.toISOString(), processedAt: request.processedAt?.toISOString() ?? null }
        : null,
    }
  },

  async leaveChat(chatId) {
    assertId(chatId, 'Чат')
    const chat = await q1<{ account_id: string }>('select account_id from telegram_chats where id = $1', [chatId])
    if (!chat) throw new ServiceError('Чат не найден')
    await enqueueCommand('leave_chat', chat.account_id, { chatId })
    return { queued: true }
  },

  async deleteAccount(id, transferToId) {
    const acc = await accountView(id)
    const target = transferToId ? String(transferToId) : null
    if (target) {
      if (!UUID_RE.test(target) || target === id) throw new ServiceError('Выберите другой аккаунт для передачи чатов', 'transferToId')
      const exists = await q1('select 1 from telegram_accounts where id = $1', [target])
      if (!exists) throw new ServiceError('Аккаунт для передачи чатов не найден', 'transferToId')
    }
    await tx(async (client) => {
      const stats = await q1<{ total: number; orphaned: number }>(
        `select count(*)::int as total,
                count(*) filter (where not exists (
                  select 1 from catalog_assignments b where b.catalog_chat_id = a.catalog_chat_id and b.account_id <> $1
                ))::int as orphaned
           from catalog_assignments a where a.account_id = $1`,
        [id],
        client,
      )
      let transferred = 0
      if (target && stats?.total) {
        const moved = await q<{ catalog_chat_id: string }>(
          `insert into catalog_assignments (catalog_chat_id, account_id)
           select catalog_chat_id, $2 from catalog_assignments where account_id = $1
           on conflict do nothing returning catalog_chat_id`,
          [id, target],
          client,
        )
        transferred = moved.length
        await q('update telegram_accounts set chats_checked_at = null where id = $1', [target], client)
        const pending = await q1(`select 1 from worker_commands where type = 'reconcile_chats' and account_id = $1 and status = 'pending'`, [target], client)
        if (!pending) await q(`insert into worker_commands (type, account_id, payload) values ('reconcile_chats', $1, '{}'::jsonb)`, [target], client)
      }
      await q('delete from telegram_accounts where id = $1', [id], client)
      await enqueueCommand('reload', null, {}, client)
      const catalogNote = !stats?.total
        ? ''
        : target
          ? ` · чаты каталога (${stats.total}) переданы другому аккаунту, новых назначений: ${transferred}`
          : stats.orphaned
            ? ` · ${stats.orphaned} чатов каталога остались без аккаунта`
            : ''
      await logEvent(
        { level: 'warning', type: 'account_disconnected', summary: `Удалён аккаунт «${acc.displayName}» и все его чаты и сообщения${catalogNote}` },
        client,
      )
    })
  },

  async listChats(query) {
    const w = new Where()
    if (query.accountId) w.add('c.account_id = ?', query.accountId)
    if (query.accountIds?.length) {
      query.accountIds.forEach((id) => assertId(id, 'Аккаунт'))
      w.add('c.account_id = any(?::uuid[])', query.accountIds)
    }
    if (query.categoryId === 'none') w.add('c.category_id is null')
    else if (query.categoryId) w.add('c.category_id = ?', query.categoryId)
    if (query.status) w.add('c.status = ?', query.status)
    const s = query.search?.trim().toLowerCase()
    if (s) w.add(`(lower(c.title) like ? or c.telegram_id like ? or lower(coalesce(c.username, '')) like ?)`, `%${s}%`, `%${s}%`, `%${s.replace(/^@/, '')}%`)
    const dir = query.dir === 'asc' ? 'asc' : 'desc'
    const order = query.sort === 'title' ? `c.title ${dir}` : query.sort === 'messages' ? `c.messages_processed ${dir}` : `c.last_activity_at ${dir} nulls last`
    const { page, pageSize, offset } = pageArgs(query.page, query.pageSize)
    const [rows, total] = await Promise.all([
      q(`select ${CHAT_SELECT} from ${CHAT_FROM} ${w.sql()} order by ${order}, c.id limit ${pageSize} offset ${offset}`, w.params),
      q1<{ n: number }>(`select count(*)::int as n from ${CHAT_FROM} ${w.sql()}`, w.params),
    ])
    return { items: rows.map(mapChat), total: total?.n ?? 0, page, pageSize }
  },

  getChat: (id) => chatView(id),

  async deleteChats(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return { deleted: 0 }
    ids.forEach((id) => assertId(id, 'Чат'))
    return tx(async (client) => {
      const rows = await q<{ title: string }>(`delete from telegram_chats where id = any($1::uuid[]) returning title`, [ids], client)
      if (rows.length > 0) {
        await enqueueCommand('reload', null, {}, client)
        await logEvent(
          {
            level: 'warning',
            type: 'settings_changed',
            summary: rows.length === 1 ? `Чат «${rows[0].title}» удалён из панели` : `Из панели удалено чатов: ${rows.length}`,
            details: { titles: rows.slice(0, 20).map((r) => r.title), total: rows.length },
          },
          client,
        )
      }
      return { deleted: rows.length }
    })
  },

  async bulkUpdateChats(ids, patch) {
    if (!Array.isArray(ids) || ids.length === 0) return { updated: 0, skipped: 0 }
    ids.forEach((id) => assertId(id, 'Чат'))
    return tx(async (client) => {
      let updated = 0
      let skipped = 0
      if (patch.categoryId !== undefined) {
        if (patch.categoryId !== null) {
          assertId(patch.categoryId, 'Категория')
          if (!(await q1('select 1 from categories where id = $1', [patch.categoryId], client))) throw new ServiceError('Категория не найдена')
        }
        const rows = await q(
          `update telegram_chats set category_id = $2,
             status = case
               when $2::uuid is null and status = 'active' then 'pending'
               when $2::uuid is not null and status = 'pending' then 'stopped'
               else status end,
             updated_at = now()
           where id = any($1::uuid[]) returning id`,
          [ids, patch.categoryId],
          client,
        )
        updated = rows.length
      }
      if (patch.status) {
        const rows =
          patch.status === 'active'
            ? await q(
                `update telegram_chats c set status = 'active', updated_at = now()
                 from telegram_accounts a
                 where c.account_id = a.id and c.id = any($1::uuid[]) and c.category_id is not null
                   and c.status not in ('unavailable','access_error') and a.status = 'active'
                 returning c.id`,
                [ids],
                client,
              )
            : await q(`update telegram_chats set status = 'stopped', updated_at = now() where id = any($1::uuid[]) and status = 'active' returning id`, [ids], client)
        skipped = ids.length - rows.length
        if (patch.categoryId === undefined) updated = rows.length
      }
      if (updated > 0) {
        await enqueueCommand('reload', null, {}, client)
        await logEvent(
          {
            level: 'info',
            type: 'settings_changed',
            chatId: ids.length === 1 ? ids[0] : null,
            categoryId: patch.categoryId ?? null,
            summary: patch.status ? `Мониторинг ${patch.status === 'active' ? 'включён' : 'остановлен'} для ${updated} чат(ов)` : `Категория назначена ${updated} чат(ам)`,
            details: { chatIds: ids.slice(0, 20), total: ids.length },
          },
          client,
        )
      }
      return { updated, skipped }
    })
  },

  async listCategories() {
    const rows = await q(`select ${CATEGORY_VIEW_SELECT} from categories cat order by cat.created_at`)
    return rows.map(mapCategoryView)
  },

  getCategory: (id) => categoryView(id),

  async createCategory(input) {
    clearPipelineCache()
    const name = String(input.name ?? '').trim()
    const slug = slugify(String(input.slug ?? ''))
    if (!name) throw new ServiceError('Укажите название категории', 'name')
    if (!slug) throw new ServiceError('Идентификатор может содержать только латиницу, цифры и дефис', 'slug')
    const settings = await getSettingsRow()
    return tx(async (client) => {
      if (await q1('select 1 from categories where slug = $1', [slug], client)) throw new ServiceError('Категория с таким идентификатором уже существует', 'slug')
      const row = await q1<{ id: string }>(
        `insert into categories (slug, name, description) values ($1, $2, $3) returning id`,
        [slug, name, String(input.description ?? '').trim()],
        client,
      )
      const id = row!.id
      const t = defaultPrompts(name)
      await insertPrompt(client, id, 'qualification', `Квалификация · ${name}`, settings.defaultModel, 0.1, t.qualification, 0.7)
      await insertPrompt(client, id, 'routing', `Маршрут · ${name}`, settings.defaultModel, 0, t.routing, 0)
      await logCategoryChange(id, 'Категория создана', client)
      return categoryView(id, client)
    })
  },

  async updateCategory(id, patch) {
    clearPipelineCache()
    const cat = await categoryView(id)
    const changes: string[] = []
    const next = { ...cat }
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new ServiceError('Укажите название категории', 'name')
      if (patch.name.trim() !== cat.name) changes.push(`Переименована: «${cat.name}» → «${patch.name.trim()}»`)
      next.name = patch.name.trim()
    }
    if (patch.slug !== undefined) {
      const slug = slugify(patch.slug)
      if (!slug) throw new ServiceError('Идентификатор может содержать только латиницу, цифры и дефис', 'slug')
      if (await q1('select 1 from categories where slug = $1 and id <> $2', [slug, id])) throw new ServiceError('Категория с таким идентификатором уже существует', 'slug')
      if (slug !== cat.slug) changes.push(`Идентификатор изменён на ${slug}`)
      next.slug = slug
    }
    if (patch.description !== undefined && patch.description !== cat.description) {
      next.description = patch.description
      changes.push('Изменено описание')
    }
    if (patch.status && patch.status !== cat.status) {
      if (patch.status !== 'active' && patch.status !== 'paused') throw new ServiceError('Недопустимый статус')
      next.status = patch.status
      changes.push(patch.status === 'active' ? 'Категория активиро��ана' : 'Категория приостанов��ена')
    }
    if (patch.applicationSettings) {
      const { dedupeWindowHours, maxPerChatPerDay } = patch.applicationSettings
      const maxPerAuthorPerDay = patch.applicationSettings.maxPerAuthorPerDay ?? cat.applicationSettings.maxPerAuthorPerDay
      const useGlobalStopWords = patch.applicationSettings.useGlobalStopWords ?? cat.applicationSettings.useGlobalStopWords
      if (!Number.isInteger(dedupeWindowHours) || dedupeWindowHours < 0 || dedupeWindowHours > 720) throw new ServiceError('Окно дедупликации: от 0 до 720 часов', 'dedupe')
      if (!Number.isInteger(maxPerChatPerDay) || maxPerChatPerDay < 0 || maxPerChatPerDay > 10_000) throw new ServiceError('Лимит заявок: от 0 до 10 000', 'maxPerDay')
      if (!Number.isInteger(maxPerAuthorPerDay) || maxPerAuthorPerDay < 0 || maxPerAuthorPerDay > 1000) throw new ServiceError('Лимит на автора: от 0 до 1000', 'maxPerAuthor')
      const useMessageContext = patch.applicationSettings.useMessageContext ?? cat.applicationSettings.useMessageContext
      const contextSize = patch.applicationSettings.contextSize ?? cat.applicationSettings.contextSize
      if (!Number.isInteger(contextSize) || contextSize < 1 || contextSize > 10) throw new ServiceError('Сообщений в конт��ксте: от 1 до 10', 'contextSize')
      next.applicationSettings = {
        dedupeWindowHours,
        maxPerChatPerDay,
        maxPerAuthorPerDay,
        useGlobalStopWords: !!useGlobalStopWords,
        useMessageContext: !!useMessageContext,
        contextSize,
      }
      if (!!useGlobalStopWords !== cat.applicationSettings.useGlobalStopWords) {
        changes.push(useGlobalStopWords ? 'Общие стоп-слова включены' : 'Общие стоп-слова отключены для категории')
      }
      if (!!useMessageContext !== cat.applicationSettings.useMessageContext) {
        changes.push(useMessageContext ? 'Контекст переписки включён' : 'Контекст переписки отключён')
      } else if (useMessageContext && contextSize !== cat.applicationSettings.contextSize) {
        changes.push(`Сообщений в контексте: ${contextSize}`)
      }
      changes.push('Обновлены настройки формирования заявок')
    }
    if (patch.schedule) {
      const s = normalizeSchedule(patch.schedule)
      if (s.enabled && (!isTime(patch.schedule.from) || !isTime(patch.schedule.to))) throw new ServiceError('Время — в формате ЧЧ:ММ', 'schedule')
      next.schedule = s
      if (JSON.stringify(s) !== JSON.stringify(cat.schedule)) changes.push(`Расписание: ${describeSchedule(s)}${s.enabled ? (s.outside === 'skip' ? ', вне окна не обрабатывать' : ', вне окна ответы ждут') : ''}`)
    }
    if (patch.dialog) {
      const d = normalizeDialog(patch.dialog)
      if (d.model && !MODEL_RE.test(d.model)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'dialogModel')
      if (d.enabled && !d.prompt.trim()) throw new ServiceError('Опишите, как AI должен вести переписку и к чему подвести клиента', 'dialogPrompt')
      if (d.handoffContact && !/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(d.handoffContact)) throw new ServiceError('Контакт коллеги — @username', 'handoffContact')
      next.dialog = { ...d, handoffContact: d.handoffContact ? `@${d.handoffContact.replace(/^@/, '')}` : '' }
      if (d.enabled !== cat.dialog.enabled) changes.push(d.enabled ? 'Включена многошаговая переписка' : 'Многошаговая переписка выключена')
      else if (JSON.stringify(next.dialog) !== JSON.stringify(cat.dialog)) changes.push('Обновлены настройки переписки')
    }
    if (patch.chatActivity) {
      const a = normalizeChatActivity(patch.chatActivity)
      if (a.model && !MODEL_RE.test(a.model)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'activityModel')
      if (a.enabled && !a.prompt.trim()) throw new ServiceError('Опишите, от чьего лица и о чём чаттеры общаются в чатах', 'activityPrompt')
      const rawReport = typeof patch.chatActivity.reportChatId === 'string' ? patch.chatActivity.reportChatId.trim() : ''
      if (rawReport && !a.reportChatId) throw new ServiceError('ID группы — число вроде -5359817517', 'activityReportChat')
      next.chatActivity = a
      if (a.enabled !== cat.chatActivity.enabled) changes.push(a.enabled ? 'Включено общение чаттеров в чатах' : 'Общение чаттеров в чатах выключено')
      else if (JSON.stringify(a) !== JSON.stringify(cat.chatActivity)) changes.push(`Обновлено общение в чатах (${a.chatIds.length || 'все'} чат., до ${a.perAccountPerDay} реплик на чаттера в сутки)`)
    }
    if (patch.replyRules) {
      const raw = patch.replyRules
      const r = normalizeReplyRules(raw)
      if (r.checkModel && !MODEL_RE.test(r.checkModel)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'checkModel')
      const badModel = (raw.fallbackModels ?? []).map((m) => String(m).trim()).find((m) => m && !MODEL_RE.test(m))
      if (badModel) throw new ServiceError(`«${badModel}» — не идентификатор модели. Формат: провайдер/модель`, 'fallbackModels')
      if (!Number.isInteger(Number(raw.dailyReplyLimit)) || Number(raw.dailyReplyLimit) < 0) throw new ServiceError('Лимит — целое число от 0', 'dailyReplyLimit')
      if (r.redirect.enabled && r.redirect.mode === 'template' && !r.redirect.template.trim()) throw new ServiceError('Введите текст служебного сообщения чаттера', 'redirectTemplate')
      if (r.redirect.enabled && r.redirect.mode === 'ai' && !r.redirect.prompt.trim()) throw new ServiceError('Опишите, какое служебное сообщение должен написать чаттер', 'redirectPrompt')
      next.replyRules = r
      const was = cat.replyRules
      if (r.redirect.enabled !== was.redirect.enabled) changes.push(r.redirect.enabled ? 'Включена передача лида от чаттера сендеру' : 'Передача лида от чаттера сендеру выключена')
      if (r.dailyReplyLimit !== was.dailyReplyLimit) changes.push(r.dailyReplyLimit ? `Лимит ответов: ${r.dailyReplyLimit} за 24 ч` : 'Лимит ответов снят')
      if (!!r.senderCheckPrompt.trim() !== !!was.senderCheckPrompt.trim()) changes.push(r.senderCheckPrompt.trim() ? 'Включена проверка ответов сендера' : 'Проверка ответов сендера выключена')
      if (!!r.spammerCheckPrompt.trim() !== !!was.spammerCheckPrompt.trim()) changes.push(r.spammerCheckPrompt.trim() ? 'Включена проверка ответов чаттера' : 'Проверка ответов чаттера выключена')
      if (JSON.stringify(r) !== JSON.stringify(was) && !changes.length) changes.push('Обновлён контроль ответов')
    }
    if (patch.chatScope !== undefined && patch.chatScope !== 'all') {
      throw new ServiceError('Каждая категория слушает все чаты — отбор идёт только по ключевым словам')
    }
    next.chatScope = 'all'
    if (patch.delivery) {
      const d = patch.delivery
      if (d.notifyChatId !== null) {
        assertId(d.notifyChatId, 'Чат для заявок')
        if (!(await q1('select 1 from telegram_chats where id = $1', [d.notifyChatId]))) throw new ServiceError('Чат для заявок не найден', 'notifyChatId')
      }
      const template = String(d.replyTemplate ?? '').slice(0, 4000)
      const replyPrompt = String(d.replyPrompt ?? '').slice(0, 8000)
      const replyMode = d.replyMode === 'ai' ? 'ai' : 'template'
      const replyRoute = d.replyRoute === 'private' || d.replyRoute === 'chat' || d.replyRoute === 'auto' ? d.replyRoute : cat.delivery.replyRoute
      if (replyRoute !== cat.delivery.replyRoute) {
        changes.push(`Куда отвечать: ${{ auto: 'решает AI № 2', private: 'всегда в ЛС (сендеры)', chat: 'всегда в чат (чаттеры)' }[replyRoute]}`)
      }
      const replyModel = String(d.replyModel ?? '').trim()
      if (replyModel && !MODEL_RE.test(replyModel)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'replyModel')
      // Each role is checked only when the chosen route can actually use it.
      if (d.replyEnabled && replyRoute !== 'chat') {
        if (replyMode === 'template' && !template.trim()) throw new ServiceError('Введите текст ответа сендера', 'replyTemplate')
        if (replyMode === 'ai' && !replyPrompt.trim()) throw new ServiceError('Опишите в промпте, как нейросеть должна отвечать от сендера', 'replyPrompt')
      }
      const spammerReplyTemplate = String(d.spammerReplyTemplate ?? cat.delivery.spammerReplyTemplate).slice(0, 4000)
      const spammerReplyPrompt = String(d.spammerReplyPrompt ?? cat.delivery.spammerReplyPrompt).slice(0, 8000)
      const spammerReplyMode = (d.spammerReplyMode ?? cat.delivery.spammerReplyMode) === 'ai' ? 'ai' : 'template'
      const spammerReplyModel = String(d.spammerReplyModel ?? cat.delivery.spammerReplyModel).trim()
      if (spammerReplyModel && !MODEL_RE.test(spammerReplyModel)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'spammerReplyModel')
      if (d.replyEnabled && replyRoute !== 'private') {
        if (spammerReplyMode === 'template' && !spammerReplyTemplate.trim()) throw new ServiceError('Введите текст ответа чаттера в чате', 'spammerReplyTemplate')
        if (spammerReplyMode === 'ai' && !spammerReplyPrompt.trim()) throw new ServiceError('Опишите в промпте, как нейросеть должна отвечать от чаттера в чате', 'spammerReplyPrompt')
      }
      const delay = (v: unknown, fallback: number, field: string) => {
        if (v === undefined) return fallback
        const n = Number(v)
        if (!Number.isInteger(n) || n < 0 || n > 86_400) throw new ServiceError('Пауза — целое число секунд от 0 до 86 400', field)
        return n
      }
      const replyDelaySeconds = delay(d.replyDelaySeconds, cat.delivery.replyDelaySeconds, 'replyDelaySeconds')
      const spammerReplyDelaySeconds = delay(d.spammerReplyDelaySeconds, cat.delivery.spammerReplyDelaySeconds, 'spammerReplyDelaySeconds')
      const chatIdList = (v: unknown, fallback: string[], field: string) => {
        if (v === undefined) return fallback
        if (!Array.isArray(v) || v.length > 2000) throw new ServiceError('Некорректный список чатов', field)
        const ids = [...new Set(v.map((x) => String(x).trim()))]
        if (ids.some((x) => !/^-?\d{1,20}$/.test(x))) throw new ServiceError('Некорректный ID чата — обновите страницу', field)
        return ids
      }
      const replyChatIds = chatIdList(d.replyChatIds, cat.delivery.replyChatIds, 'replyChatIds')
      const spammerReplyChatIds = chatIdList(d.spammerReplyChatIds, cat.delivery.spammerReplyChatIds, 'spammerReplyChatIds')
      if (
        spammerReplyMode !== cat.delivery.spammerReplyMode ||
        spammerReplyTemplate !== cat.delivery.spammerReplyTemplate ||
        spammerReplyPrompt !== cat.delivery.spammerReplyPrompt ||
        spammerReplyModel !== cat.delivery.spammerReplyModel
      ) {
        changes.push('Обновлён текст ответа чаттера в чате')
      }
      if (spammerReplyDelaySeconds !== cat.delivery.spammerReplyDelaySeconds) changes.push(`Пауза перед ответом чаттера: ${spammerReplyDelaySeconds} с`)
      if (replyDelaySeconds !== cat.delivery.replyDelaySeconds) changes.push(`Пауза перед ответом сендера: ${replyDelaySeconds} с`)
      if (spammerReplyChatIds.length !== cat.delivery.spammerReplyChatIds.length || spammerReplyChatIds.some((x) => !cat.delivery.spammerReplyChatIds.includes(x))) {
        changes.push(`Чаты чаттера: ${spammerReplyChatIds.length || 'все'}`)
      }
      if (replyChatIds.length !== cat.delivery.replyChatIds.length || replyChatIds.some((x) => !cat.delivery.replyChatIds.includes(x))) {
        changes.push(`Чаты сендера: ${replyChatIds.length || 'все'}`)
      }
      const replyTestMode = d.replyTestMode === undefined ? cat.delivery.replyTestMode : !!d.replyTestMode
      const replyTestChatId = String(d.replyTestChatId ?? cat.delivery.replyTestChatId).trim()
      if (replyTestChatId && !CHAT_ID_RE.test(replyTestChatId)) throw new ServiceError('ID группы — число со знаком минус, например -1001234567890', 'replyTestChatId')
      if (replyTestMode && !replyTestChatId) throw new ServiceError('Укажите ID тестовой группы, куда аккаунты будут писать ответы', 'replyTestChatId')
      if (replyTestMode !== cat.delivery.replyTestMode) {
        changes.push(replyTestMode ? 'Тестовый режим: ответы идут в тестовую группу' : 'Боевой режим: аккаунты пишут авторам заявок')
      }
      const b = d.bot ?? cat.delivery.bot
      const botChatId = String(b.chatId ?? '').trim()
      if (botChatId && !CHAT_ID_RE.test(botChatId)) throw new ServiceError('ID группы — число со знаком минус, например -1001234567890', 'botChatId')
      const useTopics = b.useTopics === undefined ? cat.delivery.bot.useTopics : !!b.useTopics
      if (useTopics && botChatId && !botChatId.startsWith('-100')) {
        throw new ServiceError('Топики бывают только в супергруппе — её ID начинается с -100. Для обычной группы выключите «Супергруппа с топиками».', 'botChatId')
      }
      const streamChat = (v: unknown, field: string) => {
        const id = String(v ?? '').trim()
        if (!id || id === botChatId) return ''
        if (!CHAT_ID_RE.test(id)) throw new ServiceError('ID группы — число со знаком минус, например -1001234567890', field)
        return id
      }
      const keywordsChatId = streamChat(b.keywordsChatId, 'keywordsChatId')
      const applicationsChatId = streamChat(b.applicationsChatId, 'applicationsChatId')
      const repliesChatId = streamChat(b.repliesChatId, 'repliesChatId')
      // Topics exist only in supergroups (-100…); for the main group the operator's switch decides.
      const topic = (v: unknown, field: string, ownChat = '') => {
        if (ownChat ? !ownChat.startsWith('-100') : !useTopics) return null
        if (v === null || v === undefined || v === '') return null
        const n = Number(v)
        if (!Number.isInteger(n) || n < 1 || n > 2_147_483_647) throw new ServiceError('ID топика — целое положительное число', field)
        return n
      }
      const botId = b.botId === undefined ? cat.delivery.bot.botId : b.botId
      if (botId !== null) {
        assertId(botId, 'Бот')
        if (!(await q1('select 1 from bots where id = $1', [botId]))) throw new ServiceError('Бот не найден — обновите страницу', 'botId')
      }
      const accountIds = async (value: unknown, fallback: ID[], field: string) => {
        if (value === undefined) return fallback
        if (!Array.isArray(value) || value.length > 200) throw new ServiceError('Некорректный список аккаунтов', field)
        const ids = [...new Set(value.map(String))]
        for (const v of ids) assertId(v, 'Аккаунт')
        if (ids.length) {
          const found = await q1<{ n: number }>('select count(*)::int n from telegram_accounts where id = any($1::uuid[])', [ids])
          if (found!.n !== ids.length) throw new ServiceError('Часть аккаунтов удалена — обновите страницу', field)
        }
        return ids
      }
      const senderAccountIds = await accountIds(d.senderAccountIds, cat.delivery.senderAccountIds, 'senderAccountIds')
      const spammerAccountIds = await accountIds(d.spammerAccountIds, cat.delivery.spammerAccountIds, 'spammerAccountIds')
      if (senderAccountIds.some((x) => spammerAccountIds.includes(x))) {
        throw new ServiceError('Один аккаунт не может быть и сендером, и чаттером — снимите его в одном из списков', 'spammerAccountIds')
      }
      const sameSet = (a: ID[], b: ID[]) => a.length === b.length && a.every((x) => b.includes(x))
      if (!sameSet(senderAccountIds, cat.delivery.senderAccountIds)) changes.push(`Отправители: ${senderAccountIds.length || 'аккаунт-парсер'}`)
      if (!sameSet(spammerAccountIds, cat.delivery.spammerAccountIds)) changes.push(`Чаттеры: ${spammerAccountIds.length || 'аккаунт-парсер'}`)
      if (botId !== cat.delivery.bot.botId) changes.push('Сменён бот категории')
      next.delivery = {
        notifyChatId: d.notifyChatId,
        replyEnabled: !!d.replyEnabled,
        replyMode,
        replyRoute,
        replyTemplate: template,
        replyPrompt,
        replyModel,
        replyDelaySeconds,
        replyChatIds,
        spammerReplyMode,
        spammerReplyTemplate,
        spammerReplyPrompt,
        spammerReplyModel,
        spammerReplyDelaySeconds,
        spammerReplyChatIds,
        replyTestMode,
        replyTestChatId,
        senderAccountIds,
        spammerAccountIds,
        bot: {
          botId,
          chatId: botChatId,
          useTopics,
          keywordsTopicId: topic(b.keywordsTopicId, 'keywordsTopicId', keywordsChatId),
          applicationsTopicId: topic(b.applicationsTopicId, 'applicationsTopicId', applicationsChatId),
          repliesTopicId: topic(b.repliesTopicId, 'repliesTopicId', repliesChatId),
          keywordsChatId,
          applicationsChatId,
          repliesChatId,
          sendKeywords: !!b.sendKeywords,
          // The leads group only receives messages the parser group has already shown.
          sendApplications: !!b.sendApplications && !!b.sendKeywords,
          sendReplies: !!b.sendReplies,
        },
      }
      changes.push('Обновлена доставка заявок')
    }
    if (!changes.length) return cat
    return tx(async (client) => {
      await q(
        `update categories set name = $2, slug = $3, description = $4, status = $5, dedupe_window_hours = $6, max_per_chat_per_day = $7,
           chat_scope = $8, notify_chat_id = $9, reply_enabled = $10, reply_template = $11, reply_mode = $12, reply_prompt = $13,
           bot_chat_id = $14, bot_keywords_topic = $15, bot_applications_topic = $16, bot_replies_topic = $17,
           bot_send_keywords = $18, bot_send_applications = $19, bot_send_replies = $20, bot_id = $21, bot_use_topics = $22,
           bot_keywords_chat = $23, bot_applications_chat = $24, bot_replies_chat = $25, reply_model = $26, reply_route = $27,
           reply_test_mode = $28, reply_test_chat = $29, updated_at = now() where id = $1`,
        [id, next.name, next.slug, next.description, next.status, next.applicationSettings.dedupeWindowHours, next.applicationSettings.maxPerChatPerDay,
          next.chatScope, next.delivery.notifyChatId, next.delivery.replyEnabled, next.delivery.replyTemplate, next.delivery.replyMode, next.delivery.replyPrompt,
          next.delivery.bot.chatId, next.delivery.bot.keywordsTopicId, next.delivery.bot.applicationsTopicId, next.delivery.bot.repliesTopicId,
          next.delivery.bot.sendKeywords, next.delivery.bot.sendApplications, next.delivery.bot.sendReplies, next.delivery.bot.botId, next.delivery.bot.useTopics,
          next.delivery.bot.keywordsChatId, next.delivery.bot.applicationsChatId, next.delivery.bot.repliesChatId, next.delivery.replyModel, next.delivery.replyRoute,
          next.delivery.replyTestMode, next.delivery.replyTestChatId],
        client,
      )
      await q(
        `update categories set reply_delay_seconds = $2, reply_chat_ids = $3::text[], spammer_reply_mode = $4, spammer_reply_template = $5,
           spammer_reply_prompt = $6, spammer_reply_model = $7, spammer_reply_delay_seconds = $8, spammer_chat_ids = $9::text[] where id = $1`,
        [id, next.delivery.replyDelaySeconds, next.delivery.replyChatIds, next.delivery.spammerReplyMode, next.delivery.spammerReplyTemplate,
          next.delivery.spammerReplyPrompt, next.delivery.spammerReplyModel, next.delivery.spammerReplyDelaySeconds, next.delivery.spammerReplyChatIds],
        client,
      )
      await q(
        `update categories set max_per_author_per_day = $2, use_global_stop_words = $3, schedule = $4::jsonb, dialog = $5::jsonb,
           use_message_context = $6, context_size = $7, reply_rules = $8::jsonb, chat_activity = $9::jsonb where id = $1`,
        [
          id,
          next.applicationSettings.maxPerAuthorPerDay,
          next.applicationSettings.useGlobalStopWords,
          JSON.stringify(next.schedule),
          JSON.stringify(next.dialog),
          next.applicationSettings.useMessageContext,
          next.applicationSettings.contextSize,
          JSON.stringify(next.replyRules),
          JSON.stringify(next.chatActivity),
        ],
        client,
      )
      for (const [role, ids] of [['sender', next.delivery.senderAccountIds], ['spammer', next.delivery.spammerAccountIds]] as const) {
        // Kept rows retain last_used_at, so rotation continues where it left off.
        await q('delete from category_accounts where category_id = $1 and role = $2 and not (account_id = any($3::uuid[]))', [id, role, ids], client)
        if (ids.length) {
          await q(
            `insert into category_accounts (category_id, account_id, role) select $1, unnest($3::uuid[]), $2 on conflict do nothing`,
            [id, role, ids],
            client,
          )
        }
      }
      for (const s of changes) await logCategoryChange(id, s, client)
      await logEvent({ level: 'info', type: 'settings_changed', categoryId: id, summary: `Категория «${next.name}»: ${changes.join('; ')}` }, client)
      return categoryView(id, client)
    })
  },

  async listBots() {
    await listBotRows()
    const rows = await q<{ id: ID; token_encrypted: string; username: string; name: string; last_error: string | null; polled_at: Date | null; groups: number; categories: number; rn: number }>(
      `select b.id, b.token_encrypted, b.username, b.name, b.last_error, b.polled_at,
         (select count(*)::int from bot_chat_members m where m.bot_id = b.id and m.bot_status not in ('left','kicked')) groups,
         (select count(*)::int from categories c where c.bot_id = b.id) categories,
         row_number() over (order by b.created_at)::int rn
       from bots b order by b.created_at`,
    )
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      name: r.name,
      problem: tryDecryptToken(r.token_encrypted) ? r.last_error : UNDECRYPTABLE_BOT_TOKEN,
      polledAt: r.polled_at ? r.polled_at.toISOString() : null,
      groups: r.groups,
      categories: r.categories,
      isDefault: r.rn === 1,
    }))
  },

  async addBot(token) {
    const v = String(token ?? '').trim()
    if (!BOT_TOKEN_RE.test(v)) throw new ServiceError('Токен выглядит как 123456789:AA… — скопируйте его из @BotFather', 'botToken')
    let added: Awaited<ReturnType<typeof addBot>>
    try {
      added = await addBot(v)
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : 'Telegram отклонил токен', 'botToken')
    }
    await logEvent({
      level: 'info',
      type: 'settings_changed',
      summary: `Подключён бот @${added.username}: найдено групп — ${added.groups}, восстановлено категорий — ${added.categories}`,
    })
    const bot = (await serverService.listBots()).find((b) => b.id === added.id)
    return bot!
  },

  async deleteBot(id) {
    assertId(id, 'Бот')
    const row = await q1<{ username: string }>('delete from bots where id = $1 returning username', [id])
    if (!row) throw new ServiceError('Бот не найден')
    await logEvent({ level: 'info', type: 'settings_changed', summary: `Бот @${row.username} отключён` })
  },

  async listBotChats(botId) {
    let id = botId ?? null
    if (id) assertId(id, 'Бот')
    else id = (await listBotRows())[0]?.id ?? null
    if (!id) return []
    const [chats, topics] = await Promise.all([
      q<{ chat_id: string; title: string; is_forum: boolean; can_post: boolean }>(
        `select c.chat_id, c.title, c.is_forum, m.can_post from bot_chat_members m join bot_chats c on c.chat_id = m.chat_id
         where m.bot_id = $1 and m.bot_status not in ('left','kicked') order by m.updated_at desc`,
        [id],
      ),
      q<{ chat_id: string; topic_id: number; name: string | null }>(`select chat_id, topic_id, name from bot_topics order by name nulls last, topic_id`),
    ])
    return chats.map((c) => ({
      chatId: c.chat_id,
      title: c.title,
      isForum: c.is_forum,
      canPost: c.can_post,
      topics: topics.filter((t) => t.chat_id === c.chat_id).map((t) => ({ topicId: t.topic_id, name: t.name })),
    }))
  },

  async getSetupStatus() {
    const [tg, ai, bot, counts] = await Promise.all([
      telegramCredentials(),
      loadAiConfig(),
      listBotRows()
        .then((rows) => rows.length > 0)
        .catch(() => false),
      q1<{ own_api: number; accounts: number; active_accounts: number; categories: number; ready_categories: number; delivery: number; bot_groups: number; chats: number; catalog: number }>(
        `select
           (select count(*)::int from telegram_accounts where api_id is not null and api_hash_encrypted is not null) own_api,
           (select count(*)::int from telegram_accounts) accounts,
           (select count(*)::int from telegram_accounts where status = 'active') active_accounts,
           (select count(*)::int from categories where status = 'active') categories,
           (select count(*)::int from categories c where c.status = 'active'
              and exists (select 1 from filter_rules f where f.category_id = c.id and f.active and f.type <> 'exclude_any')
              and exists (select 1 from prompt_configurations p where p.category_id = c.id and p.stage = 'qualification' and btrim(p.system_prompt) <> '')) ready_categories,
           (select count(*)::int from categories c where c.status = 'active' and c.bot_chat_id <> '') delivery,
           (select count(distinct chat_id)::int from bot_chat_members where bot_status not in ('left','kicked')) bot_groups,
           (select count(*)::int from telegram_chats where status = 'active' and category_id is not null) chats,
           (select count(*)::int from catalog_chats) catalog`,
      ),
    ])
    const c = counts!
    const aiIssue = aiProblem(ai)
    const steps: SetupStep[] = [
      {
        id: 'telegram',
        done: !!tg || c.own_api > 0,
        detail: tg ? 'Общие API ID и API Hash сохранены' : c.own_api ? `Свой API у аккаунтов: ${c.own_api}` : 'Укажите API ID и API Hash с my.telegram.org при добавлении аккаунта',
      },
      {
        id: 'account',
        done: c.active_accounts > 0,
        detail: c.active_accounts ? `Активных аккаунтов: ${c.active_accounts}` : c.accounts ? 'Аккаунт добавлен, но не авторизован' : 'Добавьте аккаунт-парсер по номеру телефона',
      },
      { id: 'ai', done: !aiIssue, detail: aiIssue ?? 'Нейросеть подключена' },
      {
        id: 'bot',
        done: !!bot && c.bot_groups > 0,
        detail: !bot ? 'Создайте бота в @BotFather и вставьте токен' : c.bot_groups ? `Бот видит групп: ${c.bot_groups}` : 'Добавьте бота в группу и напишите там /id',
      },
      {
        id: 'category',
        done: c.ready_categories > 0,
        detail: c.ready_categories ? `Готовых категорий: ${c.ready_categories}` : c.categories ? 'Добавьте в категорию ключевые слова и промпт отбора' : 'Создайте категорию',
      },
      { id: 'delivery', done: c.delivery > 0, detail: c.delivery ? `Категорий с группой бота: ${c.delivery}` : 'Выберите группу и топики в категории → Доставка' },
      {
        id: 'chats',
        done: c.chats > 0,
        detail: c.chats ? `Чатов в работе: ${c.chats}` : c.catalog ? 'Чаты в каталоге ждут вступления' : 'Добавьте чаты в каталог и назначьте аккаунты',
      },
    ]
    return { steps, ready: steps.every((s) => s.done) }
  },

  async testBotDelivery(categoryId, stream) {
    const cat = await categoryView(categoryId)
    const bot = cat.delivery.bot
    if (!bot.chatId) throw new ServiceError('Сначала укажите и сохраните ID группы')
    const targets = {
      keywords: { chatId: bot.keywordsChatId || bot.chatId, topicId: bot.keywordsTopicId },
      applications: { chatId: bot.applicationsChatId || bot.chatId, topicId: bot.applicationsTopicId },
      replies: { chatId: bot.repliesChatId || bot.chatId, topicId: bot.repliesTopicId },
    } as const
    const names = { keywords: 'сообщения по ключевым словам', applications: 'заявки после AI-отбора', replies: 'ответы и переписка' } as const
    if (!(stream in targets)) throw new ServiceError('Неизвестный поток')
    try {
      await botSend((await botForCategory(bot.botId)).token, targets[stream], `Проверка связи · ${cat.name}\nСюда будут приходить: ${names[stream]}.`)
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : String(err))
    }
    return { ok: true as const }
  },

  async previewReply(categoryId, input) {
    const cat = await categoryView(categoryId)
    const custom = String(input?.message ?? '').trim().slice(0, 4000)
    const sample = custom
      ? { text: custom, authorName: 'Иван Петров', chatTitle: 'Тестовый чат', source: 'custom' as const }
      : await q1<{ text: string; authorName: string; chatTitle: string; source: 'application' }>(
          `select m.text, m.author_name as "authorName", c.title as "chatTitle", 'application' as source
           from applications ap join incoming_messages m on m.id = ap.message_id join telegram_chats c on c.id = m.chat_id
           where ap.category_id = $1 and btrim(m.text) <> '' order by ap.created_at desc limit 1`,
          [categoryId],
        )
    if (!sample) throw new ServiceError('В категории ещё нет заявок — вставьте текст сообщения для примера')
    const destination = input?.destination === 'chat' ? 'chat' : 'private'
    const mode = input?.mode === 'template' ? 'template' : 'ai'
    const startedAt = Date.now()
    let text: string
    if (mode === 'template') {
      text = fillReply(String(input?.template ?? ''), { author_name: sample.authorName, category_name: cat.name, src_title: sample.chatTitle })
      if (!text) throw new ServiceError('Шаблон ответа пуст', 'replyTemplate')
    } else {
      const prompt = String(input?.prompt ?? '').trim()
      if (!prompt) throw new ServiceError('Опишите в промпте, как нейросеть должна отвечать', 'replyPrompt')
      const model = String(input?.model ?? '').trim()
      if (model && !MODEL_RE.test(model)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'replyModel')
      try {
        text = await writeReply({ prompt, model, message: sample.text, authorName: sample.authorName, chatTitle: sample.chatTitle, categoryName: cat.name, destination })
      } catch (err) {
        throw new ServiceError(err instanceof Error ? err.message : String(err))
      }
    }
    return { text, latencyMs: Date.now() - startedAt, sample: { text: sample.text, authorName: sample.authorName, chatTitle: sample.chatTitle, source: sample.source } }
  },

  async deleteCategory(id) {
    clearPipelineCache()
    const cat = await categoryView(id)
    return tx(async (client) => {
      const chats = await q(
        `update telegram_chats set category_id = null,
           status = case when status in ('active','stopped') then 'pending' else status end, updated_at = now()
         where category_id = $1 returning id`,
        [id],
        client,
      )
      const rules = await q1<{ n: number }>('select count(*)::int as n from filter_rules where category_id = $1', [id], client)
      await q('delete from categories where id = $1', [id], client)
      await enqueueCommand('reload', null, {}, client)
      await logEvent({ level: 'warning', type: 'settings_changed', summary: `Удалена категория «${cat.name}»; ${chats.length} чат(ов) ожидают настройки`, details: { removedRules: rules?.n ?? 0 } }, client)
      return { unassignedChats: chats.length, removedRules: rules?.n ?? 0 }
    })
  },

  async listCategoryChanges(id) {
    assertId(id, 'Категория')
    const rows = await q('select * from category_changes where category_id = $1 order by at desc limit 200', [id])
    return rows.map((r) => ({ id: r.id, categoryId: r.category_id, at: new Date(r.at).toISOString(), author: r.author, summary: r.summary }))
  },

  async listRules(query) {
    const w = new Where()
    if (query.categoryId) {
      assertId(query.categoryId, 'Категория')
      w.add('r.category_id = ?', query.categoryId)
    }
    const s = query.search?.trim().toLowerCase()
    if (s) w.add(`(lower(r.name) like ? or exists (select 1 from unnest(r."values") v where lower(v) like ?))`, `%${s}%`, `%${s}%`)
    const rows = await q(`select r.* from filter_rules r ${w.sql()} order by r.category_id, r.priority, r.created_at`, w.params)
    return rows.map(mapRule)
  },

  async createRule(input) {
    clearPipelineCache()
    if (!input.name?.trim()) throw new ServiceError('Укажите название правила', 'name')
    const values = (input.values ?? []).map((v) => String(v).trim()).filter(Boolean)
    if (values.length === 0) throw new ServiceError('Добавьте хотя бы одно значение', 'values')
    assertId(input.categoryId, 'Категория')
    if (!(await q1('select 1 from categories where id = $1', [input.categoryId]))) throw new ServiceError('Выберите категорию', 'categoryId')
    if (input.chatId) assertId(input.chatId, 'Чат')
    return tx(async (client) => {
      const row = await q1(
        `insert into filter_rules (category_id, chat_id, name, type, match_mode, "values", priority, active)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
        [input.categoryId, input.chatId ?? null, input.name.trim(), input.type, input.matchMode, values, Math.floor(input.priority ?? 100), input.active ?? true],
        client,
      )
      await logCategoryChange(input.categoryId, `Добавлено правило «${input.name.trim()}»`, client)
      return mapRule(row!)
    })
  },

  async updateRule(id, patch) {
    clearPipelineCache()
    assertId(id, 'Правило')
    const current = await q1('select * from filter_rules where id = $1', [id])
    if (!current) throw new ServiceError('Правило не найдено')
    const rule = { ...mapRule(current), ...patch }
    if (!rule.name.trim()) throw new ServiceError('Укажите название правила', 'name')
    rule.values = rule.values.map((v) => String(v).trim()).filter(Boolean)
    if (rule.values.length === 0) throw new ServiceError('Добавьте хотя бы одно значение', 'values')
    if (rule.chatId) assertId(rule.chatId, 'Чат')
    return tx(async (client) => {
      const row = await q1(
        `update filter_rules set category_id = $2, chat_id = $3, name = $4, type = $5, match_mode = $6, "values" = $7, priority = $8, active = $9
         where id = $1 returning *`,
        [id, rule.categoryId, rule.chatId, rule.name.trim(), rule.type, rule.matchMode, rule.values, Math.floor(rule.priority), rule.active],
        client,
      )
      await logCategoryChange(rule.categoryId, `Изменено правило «${rule.name.trim()}»`, client)
      return mapRule(row!)
    })
  },

  async deleteRule(id) {
    clearPipelineCache()
    assertId(id, 'Правило')
    await tx(async (client) => {
      const row = await q1('delete from filter_rules where id = $1 returning category_id, name', [id], client)
      if (!row) throw new ServiceError('Правило не найдено')
      await logCategoryChange(row.category_id, `Удалено правило «${row.name}»`, client)
    })
  },

  async listPrompts(categoryId) {
    assertId(categoryId, 'Категория')
    const rows = await q(`select ${PROMPT_SELECT} from prompt_configurations p where p.category_id = $1 order by p.stage`, [categoryId])
    return rows.map(mapPrompt)
  },

  async savePromptVersion(id, input) {
    clearPipelineCache()
    assertId(id, 'Промпт')
    if (!input.systemPrompt?.trim()) throw new ServiceError('Системная инструкция не может быть пустой', 'systemPrompt')
    if (!(input.temperature >= 0 && input.temperature <= 1)) throw new ServiceError('Температура должна быть от 0 до 1', 'temperature')
    if (!(input.minConfidence >= 0 && input.minConfidence <= 1)) throw new ServiceError('Порог уверенности должен быть от 0 до 1', 'minConfidence')
    if (!MODEL_RE.test(input.model?.trim() ?? '')) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5-mini', 'model')
    input = { ...input, model: input.model.trim() }
    return tx(async (client) => {
      const p = await q1('select * from prompt_configurations where id = $1 for update', [id], client)
      if (!p) throw new ServiceError('Промпт не найден')
      const version = p.current_version + 1
      await q(
        `update prompt_configurations set system_prompt = $2, model = $3, temperature = $4, min_confidence = $5, current_version = $6 where id = $1`,
        [id, input.systemPrompt, input.model, input.temperature, input.minConfidence, version],
        client,
      )
      await q(
        `insert into prompt_versions (prompt_id, version, author, note, system_prompt, model, temperature) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, version, currentAdminName(), input.note?.trim() || 'Без комментария', input.systemPrompt, input.model, input.temperature],
        client,
      )
      await logCategoryChange(p.category_id, `${p.stage === 'qualification' ? 'Промпт квалификации' : 'Промпт маршрута'}: сохранена версия ${version}`, client)
      const row = await q1(`select ${PROMPT_SELECT} from prompt_configurations p where p.id = $1`, [id], client)
      return mapPrompt(row!)
    })
  },

  async listMessages(query) {
    const w = new Where()
    if (query.onlyApplications) w.add('ap.id is not null')
    if (query.categoryId) w.add('m.category_id = ?', query.categoryId)
    if (query.accountId) w.add('m.account_id = ?', query.accountId)
    if (query.chatId) w.add('m.chat_id = ?', query.chatId)
    if (query.outcome === 'pending') w.add(`r.status in ('pending','processing')`)
    else if (query.outcome === 'error') w.add(`(r.outcome = 'error' or r.status = 'failed')`)
    else if (query.outcome) w.add('r.outcome = ?', query.outcome)
    if (query.destination) w.add(`r.ai2->>'destination' = ?`, query.destination)
    if (query.applicationStatus) w.add('ap.status = ?', query.applicationStatus)
    if (query.from) w.add('m.received_at >= ?', new Date(query.from))
    if (query.to) w.add('m.received_at <= ?', new Date(query.to))
    const s = query.search?.trim().toLowerCase()
    if (s) w.add('(lower(m.text) like ? or lower(m.author_name) like ?)', `%${s}%`, `%${s}%`)
    const { page, pageSize, offset } = pageArgs(query.page, query.pageSize)
    const [items, total] = await Promise.all([
      messagesWhere(w, 'm.received_at desc, m.id', pageSize, offset),
      q1<{ n: number }>(`select count(*)::int as n from ${MESSAGE_FROM} ${w.sql()}`, w.params),
    ])
    return { items, total: total?.n ?? 0, page, pageSize }
  },

  async getMessage(id) {
    assertId(id, 'Сообщение')
    const [item] = await messagesWhere(new Where().add('m.id = ?', id), 'm.id', 1)
    if (!item) throw new ServiceError('Сообщение не найдено')
    return item
  },

  async setApplicationStatus(applicationId, status) {
    assertId(applicationId, 'Заявка')
    if (!APPLICATION_STATUSES.includes(status)) throw new ServiceError('Недопустимый статус заявки')
    const row = await q1('update applications set status = $2 where id = $1 returning *', [applicationId, status])
    if (!row) throw new ServiceError('Заявка не найдена')
    return { id: row.id, messageId: row.message_id, createdAt: new Date(row.created_at).toISOString(), status: row.status, destination: row.destination }
  },

  async listEvents(query) {
    const w = new Where()
    if (query.id) w.add('e.id = ?', query.id)
    if (query.level) w.add('e.level = ?', query.level)
    if (query.type) w.add('e.type = ?', query.type)
    if (query.accountId) w.add('e.account_id = ?', query.accountId)
    if (query.categoryId) w.add('e.category_id = ?', query.categoryId)
    if (query.chatId) w.add('e.chat_id = ?', query.chatId)
    if (query.messageId) w.add('e.message_id = ?', query.messageId)
    if (query.period && query.period !== 'all') {
      const settings = await getSettingsRow()
      w.add('e.at >= ?', await periodSince(query.period, settings.timezone))
    }
    if (query.since) {
      const since = new Date(query.since)
      if (Number.isNaN(since.getTime())) throw new ServiceError('Некорректная дата')
      w.add('e.at > ?', since.toISOString())
    }
    const s = query.search?.trim().toLowerCase()
    if (s) w.add(`(lower(e.summary) like ? or lower(coalesce(e.details::text, '')) like ?)`, `%${s}%`, `%${s}%`)
    const { page, pageSize, offset } = pageArgs(query.page, query.pageSize ?? 50)
    const [items, total] = await Promise.all([
      eventsWhere(w, pageSize, offset),
      q1<{ n: number }>(`select count(*)::int as n from system_events e ${w.sql()}`, w.params),
    ])
    return { items, total: total?.n ?? 0, page, pageSize }
  },

  async markErrorsRead() {
    const readAt = new Date().toISOString()
    await q(`update app_settings set data = data || $1::jsonb where id = 1`, [JSON.stringify({ errorsReadAt: readAt })])
    return { readAt }
  },

  getSettings: () => getSettingsRow(),

  async updateSettings(patch) {
    const clean = Object.fromEntries(Object.entries(patch ?? {}).filter(([k]) => SETTINGS_KEYS.includes(k as keyof AppSettings))) as Partial<AppSettings>
    if (clean.processingConcurrency !== undefined && !(clean.processingConcurrency >= 1 && clean.processingConcurrency <= 32)) {
      throw new ServiceError('Допустимо от 1 до 32 параллельных обработчиков', 'processingConcurrency')
    }
    if (clean.aiTimeoutSeconds !== undefined && !(clean.aiTimeoutSeconds >= 5 && clean.aiTimeoutSeconds <= 300)) {
      throw new ServiceError('Тайм-аут AI: от 5 до 300 секунд', 'aiTimeoutSeconds')
    }
    if (clean.chatSyncIntervalMinutes !== undefined && !(clean.chatSyncIntervalMinutes >= 5 && clean.chatSyncIntervalMinutes <= 1440)) {
      throw new ServiceError('Св��рка с каталогом: от 5 до 1440 минут', 'chatSyncIntervalMinutes')
    }
    if (clean.joinIntervalSeconds !== undefined && !(clean.joinIntervalSeconds >= 30 && clean.joinIntervalSeconds <= 3600)) {
      throw new ServiceError('Пауза между вступлениями: от 30 до 3600 секунд', 'joinIntervalSeconds')
    }
    for (const k of ['alertsChatId', 'summaryChatId'] as const) {
      if (clean[k] === undefined) continue
      clean[k] = String(clean[k] ?? '').trim()
      if (clean[k] && !CHAT_ID_RE.test(clean[k]!)) throw new ServiceError('ID группы — число со знаком минус, например -1001234567890', k)
    }
    for (const k of ['alertsTopicId', 'summaryTopicId'] as const) {
      if (clean[k] === undefined) continue
      const n = clean[k] === null || (clean[k] as unknown) === '' ? null : Number(clean[k])
      if (n !== null && !(Number.isInteger(n) && n > 0)) throw new ServiceError('ID топика — положительное число', k)
      clean[k] = n
    }
    if (clean.reportBotId !== undefined) clean.reportBotId = clean.reportBotId ? String(clean.reportBotId) : null
    if (clean.summaryHour !== undefined && !(Number.isInteger(clean.summaryHour) && clean.summaryHour >= 0 && clean.summaryHour <= 23)) {
      throw new ServiceError('Час сводки: от 0 до 23', 'summaryHour')
    }
    if (clean.summaryMorningHour !== undefined) {
      const hour = clean.summaryMorningHour === null || (clean.summaryMorningHour as unknown) === '' ? null : Number(clean.summaryMorningHour)
      if (hour !== null && !(Number.isInteger(hour) && hour >= 0 && hour <= 23)) throw new ServiceError('Час утренней сводки: от 0 до 23', 'summaryMorningHour')
      const evening = clean.summaryHour ?? (hour === null ? 21 : ((await getSettingsRow()).summaryHour ?? 21))
      if (hour !== null && hour >= evening) throw new ServiceError('Утренняя сводка должна быть раньше вечерней', 'summaryMorningHour')
      clean.summaryMorningHour = hour
    }
    if (clean.summaryCategoryReports !== undefined) clean.summaryCategoryReports = clean.summaryCategoryReports === true
    if (clean.notifyOnSpamBlock !== undefined) clean.notifyOnSpamBlock = clean.notifyOnSpamBlock === true
    if (clean.alertSilenceHours !== undefined && !(Number.isInteger(clean.alertSilenceHours) && clean.alertSilenceHours >= 0 && clean.alertSilenceHours <= 168)) {
      throw new ServiceError('Тишина: от 0 до 168 часов', 'alertSilenceHours')
    }
    if (clean.alertNoApplicationsHours !== undefined && !(Number.isInteger(clean.alertNoApplicationsHours) && clean.alertNoApplicationsHours >= 0 && clean.alertNoApplicationsHours <= 168)) {
      throw new ServiceError('Нет заявок: от 0 до 168 часов', 'alertNoApplicationsHours')
    }
    if (clean.alertLostChatsPerDay !== undefined && !(Number.isInteger(clean.alertLostChatsPerDay) && clean.alertLostChatsPerDay >= 0 && clean.alertLostChatsPerDay <= 1000)) {
      throw new ServiceError('Потеря чатов: от 0 до 1000 в сутки', 'alertLostChatsPerDay')
    }
    if (clean.alertBalanceBelow !== undefined && !(Number.isFinite(clean.alertBalanceBelow) && clean.alertBalanceBelow >= 0)) {
      throw new ServiceError('Порог баланса — число не меньше 0', 'alertBalanceBelow')
    }
    if (clean.notifyOnBotRemoved !== undefined) clean.notifyOnBotRemoved = clean.notifyOnBotRemoved === true
    if (clean.autoRejoinKicked !== undefined) clean.autoRejoinKicked = clean.autoRejoinKicked === true
    if (clean.joinsPaused !== undefined) clean.joinsPaused = clean.joinsPaused === true
    if (clean.autoLeaveExtraChats !== undefined) clean.autoLeaveExtraChats = clean.autoLeaveExtraChats === true
    if (clean.workspaceName !== undefined && !clean.workspaceName.trim()) throw new ServiceError('Укажите название пространства', 'workspaceName')
    if (clean.defaultModel !== undefined) {
      clean.defaultModel = String(clean.defaultModel).trim()
      if (!MODEL_RE.test(clean.defaultModel)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5-mini', 'defaultModel')
    }
    if (clean.taskModels !== undefined) {
      const raw = (clean.taskModels && typeof clean.taskModels === 'object' ? clean.taskModels : {}) as Record<string, unknown>
      const next: TaskModels = {}
      for (const t of AI_TASKS) {
        const m = String(raw[t.id] ?? '').trim()
        if (m && !MODEL_RE.test(m)) throw new ServiceError(`${t.label}: неверный идентификатор модели`, 'taskModels')
        if (m) next[t.id] = m
      }
      clean.taskModels = next
    }
    if (clean.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat('ru-RU', { timeZone: clean.timezone })
      } catch {
        throw new ServiceError('Неизвестный часовой пояс', 'timezone')
      }
    }
    return tx(async (client) => {
      const row = await q1<{ data: AppSettings }>(
        `update app_settings set data = data || $1::jsonb, updated_at = now() where id = 1 returning data`,
        [JSON.stringify(clean)],
        client,
      )
      await enqueueCommand('reload', null, {}, client)
      await logEvent({ level: 'info', type: 'settings_changed', summary: 'Изменены общие настройки', details: { fields: Object.keys(clean) } }, client)
      return row!.data
    })
  },

  async applyDefaultModel() {
    const { defaultModel } = await getSettingsRow()
    return tx(async (client) => {
      const prompts = await q<{ id: string; category_id: string; stage: string; system_prompt: string; temperature: number; current_version: number }>(
        `select id, category_id, stage, system_prompt, temperature, current_version from prompt_configurations where model <> $1 for update`,
        [defaultModel],
        client,
      )
      for (const p of prompts) {
        const version = p.current_version + 1
        await q('update prompt_configurations set model = $2, current_version = $3 where id = $1', [p.id, defaultModel, version], client)
        await q(
          `insert into prompt_versions (prompt_id, version, author, note, system_prompt, model, temperature) values ($1, $2, $3, $4, $5, $6, $7)`,
          [p.id, version, currentAdminName(), `Модель изменена на ${defaultModel}`, p.system_prompt, defaultModel, p.temperature],
          client,
        )
        await logCategoryChange(p.category_id, `${p.stage === 'qualification' ? 'Промпт квалификации' : 'Промпт маршрутизации'}: модель ${defaultModel}`, client)
      }
      return { updated: prompts.length }
    })
  },

  getIntegrations: () => integrationsStatus(),

  async updateIntegrations(patch) {
    try {
      assertEncryptionKey()
    } catch {
      throw new ServiceError('На сервере не задан SESSION_ENCRYPTION_KEY — ключи нельзя сохранить в зашифрованном виде')
    }
    const p = patch ?? {}
    if (p.telegramApiId !== undefined) {
      const v = String(p.telegramApiId).trim()
      if (v && !/^\d{3,12}$/.test(v)) throw new ServiceError('API ID — это число с my.telegram.org', 'telegramApiId')
      await setSecret('telegram_api_id', v || null)
    }
    if (p.telegramApiHash !== undefined) {
      const v = String(p.telegramApiHash).trim()
      if (v && !/^[0-9a-f]{32}$/i.test(v)) throw new ServiceError('API Hash — 32 шестнадцатеричных символа', 'telegramApiHash')
      await setSecret('telegram_api_hash', v || null)
    }
    if (p.aiApiKey !== undefined) {
      const v = String(p.aiApiKey).trim()
      if (v.length > 500) throw new ServiceError('Слишком длинный ключ', 'aiApiKey')
      await setSecret('ai_api_key', v || null)
    }
    if (p.botToken !== undefined && String(p.botToken).trim()) await serverService.addBot(String(p.botToken))
    const settingsPatch: Partial<AppSettings> = {}
    if (p.aiProvider !== undefined) {
      if (p.aiProvider !== 'vercel-ai-gateway' && p.aiProvider !== 'openai-compatible') throw new ServiceError('Неизвестный AI-провайдер', 'aiProvider')
      settingsPatch.aiProvider = p.aiProvider
    }
    if (p.aiBaseUrl !== undefined) {
      const v = String(p.aiBaseUrl).trim()
      if (v) {
        let url: URL
        try {
          url = new URL(v)
        } catch {
          throw new ServiceError('Некорректный Base URL', 'aiBaseUrl')
        }
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.)/.test(url.hostname))) {
          throw new ServiceError('Base URL должен начинаться с https://', 'aiBaseUrl')
        }
      }
      settingsPatch.aiBaseUrl = v
    }
    if (Object.keys(settingsPatch).length) {
      await q(`update app_settings set data = data || $1::jsonb, updated_at = now() where id = 1`, [JSON.stringify(settingsPatch)])
    }
    await enqueueCommand('reload', null)
    await logEvent({ level: 'info', type: 'settings_changed', summary: 'Изменены интеграции (Telegram API / AI)', details: { fields: Object.keys(p) } })
    return integrationsStatus()
  },

  async runCycle() {
    return runTick(45_000)
  },

  async getAiUsage() {
    const settings = await getSettingsRow()
    const tz = settings.timezone || 'Europe/Moscow'
    const ai = await loadAiConfig()
    const balanceSupported = ai.provider === 'vercel-ai-gateway' || /vsegpt\.ru|openrouter\.ai/i.test(ai.baseUrl)
    const [snap, todaySince, monthSince] = await Promise.all([snapshotBalance(), localDayStart(tz), localMonthStart(tz)])
    const [{ currency: todayCurrency, ...today }, { currency: monthCurrency, ...month }] = await Promise.all([usageSince(todaySince), usageSince(monthSince)])
    return {
      balance: snap?.balance ?? null,
      currency: snap?.currency || todayCurrency || monthCurrency || '',
      balanceAt: snap?.at ? new Date(snap.at).toISOString() : null,
      balanceSupported,
      balanceError: snap ? null : balanceError(),
      today,
      month,
    }
  },

  async listFeedback(categoryId) {
    const rows = await q<{
      id: ID
      message_id: ID | null
      text: string
      chat_title: string
      human_relevant: boolean
      ai_relevant: boolean | null
      ai_reason: string | null
      reacted_by: string | null
      updated_at: Date
    }>(
      `select id, message_id, text, chat_title, human_relevant, ai_relevant, ai_reason, reacted_by, updated_at from ai_feedback
       where category_id = $1 order by (ai_relevant is distinct from human_relevant) desc, updated_at desc limit 200`,
      [categoryId],
    )
    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id,
      text: r.text,
      chatTitle: r.chat_title,
      humanRelevant: r.human_relevant,
      aiRelevant: r.ai_relevant,
      aiReason: r.ai_reason,
      reactedBy: r.reacted_by,
      createdAt: r.updated_at.toISOString(),
    }))
  },

  async deleteFeedback(id) {
    await q('delete from ai_feedback where id = $1', [id])
  },

  async listAiModels() {
    const ai = await loadAiConfig()
    const gateway = ai.provider === 'vercel-ai-gateway'
    const base = gateway ? 'https://ai-gateway.vercel.sh/v1' : ai.baseUrl.replace(/\/+$/, '')
    const cacheKey = `${base}|${ai.apiKey ? 'k' : ''}`
    if (modelsCache && modelsCache.key === cacheKey && Date.now() - modelsCache.at < 10 * 60_000) return modelsCache.view
    const priceUnit = gateway ? '$ за 1M токенов' : /vsegpt\.ru/i.test(base) ? '₽ за 1K токенов' : /openrouter\.ai/i.test(base) ? '$ за 1M токенов' : ''
    const perToken = gateway || /openrouter\.ai/i.test(base)
    try {
      const res = await fetch(`${base}/models`, { headers: ai.apiKey && !gateway ? { Authorization: `Bearer ${ai.apiKey}` } : {}, signal: AbortSignal.timeout(10_000) })
      if (!res.ok) throw new Error(`Провайдер ответил ${res.status}`)
      const body = (await res.json()) as { data?: { id: string; name?: string; type?: string; pricing?: Record<string, string | number> }[] }
      const price = (v: unknown) => {
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) return null
        return perToken ? Math.round(n * 1e6 * 1000) / 1000 : n
      }
      const models = (body.data ?? [])
        .filter((m) => m.id && (!m.type || m.type === 'language') && !/^(vis-|img|txt2|tts|stt|emb|audio|video|music|utils)/i.test(m.id))
        .map((m) => ({
          id: m.id,
          name: m.name ?? m.id,
          input: price(m.pricing?.prompt ?? m.pricing?.input),
          output: price(m.pricing?.completion ?? m.pricing?.output),
        }))
        .sort((a, b) => a.id.localeCompare(b.id))
      const view = { models, priceUnit, error: null }
      modelsCache = { key: cacheKey, at: Date.now(), view }
      return view
    } catch (err) {
      return { models: [], priceUnit, error: err instanceof Error ? err.message : String(err) }
    }
  },

  async sendTestReport(stream) {
    if (stream !== 'alerts' && stream !== 'summary') throw new ServiceError('Неизвестный тип отчёта')
    try {
      await sendTestReport(await getSettingsRow(), stream)
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : String(err))
    }
    return { ok: true as const }
  },

  async runReportsNow(kind) {
    if (kind !== 'categories' && kind !== 'alerts') throw new ServiceError('Неизвестный тип отчёта')
    try {
      return await runReportsNow(await getSettingsRow(), kind)
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : String(err))
    }
  },
}
