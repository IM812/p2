import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { q, q1 } from '../server/db'
import { sendAsAccount } from './account-report'
import type { AppSettings } from '../types'
import { localDayStart } from './ai-usage'
import { BotApiError, botSend, escapeHtml as h } from './bot'
import { botForCategory } from './bots'
import { errorText, floodWaitSeconds, sleep } from './events'
import { type ClientProvider, ephemeralClients } from './tg-client'
import { pluralize } from '../format'

/** Live feed of published comments. Overridable per server with NC_FEED_CHAT_ID. */
const FEED_CHAT_ID = () => process.env.NC_FEED_CHAT_ID?.trim() || '-5344622884'

async function loadSettings() {
  return (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data ?? null
}

/** Evening report goes to NC_REPORT_CHAT_ID, otherwise to the common summary/alerts group from the settings. */
function reportChatId(s: AppSettings) {
  return process.env.NC_REPORT_CHAT_ID?.trim() || s.summaryChatId?.trim() || s.alertsChatId?.trim() || ''
}

/** The feed may go through another bot than the reports: the one that is a member of the feed group (NC_FEED_BOT_ID). */
async function sendHtml(s: AppSettings, chatId: string, text: string, botId?: string) {
  const bot = await botForCategory(botId || s.reportBotId || null)
  try {
    await botSend(bot.token, { chatId, topicId: null }, text, [], { html: true })
  } catch (err) {
    // A basic group that became a supergroup: Telegram names the new ID, so one retry delivers it.
    if (err instanceof BotApiError && err.migrateTo) {
      console.error(`[nc-monitor] ${chatId} стала супергруппой, новый ID: ${err.migrateTo} — обновите NC_FEED_CHAT_ID`)
      await botSend(bot.token, { chatId: String(err.migrateTo), topicId: null }, text, [], { html: true })
      return
    }
    throw err
  }
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Account as shown in every Telegram notification: name plus @username, so it is always clear who is meant. */
export function accountLabel(name: string, username?: string | null) {
  const handle = username?.trim().replace(/^@/, '')
  return handle ? `<b>${h(name)}</b> (@${h(handle)})` : `<b>${h(name)}</b>`
}

interface FeedRow {
  account_id: string | null
  account: string
  account_username: string | null
  channel: string
  username: string | null
  post_id: string
  message_id: string | null
  text: string | null
  post_text: string | null
  status: string
  error: string | null
  campaign: string
  category_chat: string | null
  category_bot: string | null
}

/** «Военфонд · Мягкая агитация» → «Мягкая агитация»: the scenario part of a project name. */
const scenarioOf = (campaign: string) => campaign.split('·').pop()?.trim() || campaign

async function loadFeedRow(commentId: string) {
  return q1<FeedRow>(
    `select c.account_id, coalesce(a.display_name, '—') as account, a.username as account_username, coalesce(nullif(ch.title, ''), ch.link) as channel, ch.username,
            c.post_id::text, c.telegram_message_id::text as message_id, c.comment_text as text, c.post_text, c.status, c.error,
            p.name as campaign, coalesce(nullif(trim(p.feed_chat_id), ''), nullif(trim(cat.chat_activity->>'reportChatId'), '')) as category_chat,
            cat.bot_id as category_bot
     from neurocomment_comments c
     join neurocomment_channels ch on ch.id = c.channel_id
     join neurocomment_campaigns p on p.id = ch.campaign_id
     left join categories cat on cat.id = p.category_id
     left join telegram_accounts a on a.id = c.account_id
     where c.id = $1`,
    [commentId],
  )
}

/**
 * A project with its own feed group, or one tied to a category, writes into that group (for a category — the one its
 * chatters report to) through the category's bot, or the default bot. Other projects keep the shared feed.
 */
async function sendFeed(s: AppSettings, r: FeedRow, text: string, client?: TelegramClient | null) {
  if (!r.category_chat) return sendHtml(s, FEED_CHAT_ID(), text, process.env.NC_FEED_BOT_ID?.trim())
  const bot = await botForCategory(r.category_bot)
  // The neurocommenter reports its own work; the bot steps in only when the account cannot post there.
  if (client && r.account_id) {
    try {
      return await sendAsAccount(client, r.account_id, r.category_chat, text, bot.token)
    } catch (err) {
      console.error(`[nc-monitor] лента от аккаунта ${r.account}:`, errorText(err))
    }
  }
  await botSend(bot.token, { chatId: r.category_chat, topicId: null }, text, [], { html: true })
}

/** Posts one line of the live feed: who wrote what and where. Never throws, so publishing is not affected. */
export async function notifyCommentSent(commentId: string, client?: TelegramClient) {
  try {
    const [s, r] = await Promise.all([loadSettings(), loadFeedRow(commentId)])
    if (!s || !r) return
    const link = r.username ? `https://t.me/${r.username}/${r.post_id}${r.message_id ? `?comment=${r.message_id}` : ''}` : null
    const channel = r.username ? `<a href="${h(`https://t.me/${r.username}`)}">${h(r.channel)}</a>` : h(r.channel)
    const postLink = r.username ? `https://t.me/${r.username}/${r.post_id}` : null
    const postText = (r.post_text ?? '').replace(/\s+/g, ' ').trim()
    const links = [
      link ? `<a href="${h(link)}">Открыть комментарий</a>` : null,
      postLink ? `<a href="${h(postLink)}">Открыть пост</a>` : null,
    ].filter(Boolean)
    const lines = [
      '<b>Я нейрокомментатор</b>',
      `💬 ${accountLabel(r.account, r.account_username)} оставил(а) комментарий в канале ${channel}`,
      `<b>Сценарий:</b> ${h(scenarioOf(r.campaign))}`,
      '',
      '<b>Под постом:</b>',
      `<blockquote>${postText ? h(clip(postText, 200)) : '<i>пост без текста</i>'}</blockquote>`,
      '<b>Текст комментария:</b>',
      `<blockquote>${h(clip(r.text ?? '', 600))}</blockquote>`,
      ...(links.length ? [links.join(' · ')] : []),
    ]
    await sendFeed(s, r, lines.join('\n'), client)
  } catch (err) {
    console.error('[nc-monitor] лента:', errorText(err))
  }
}

export async function notifyCommentFailed(commentId: string, accountId?: string | null, provider?: ClientProvider) {
  try {
    const [s, r] = await Promise.all([loadSettings(), loadFeedRow(commentId)])
    if (!s || !r) return
    // A failed comment clears its account on the row, so the one that tried is passed in.
    r.account_id ??= accountId ?? null
    if (accountId && r.account === '—') {
      const acc = await q1<{ display_name: string; username: string | null }>('select display_name, username from telegram_accounts where id = $1', [accountId])
      if (acc) Object.assign(r, { account: acc.display_name, account_username: acc.username })
    }
    const handle = provider && r.account_id && r.category_chat ? await provider(r.account_id).catch(() => null) : null
    const lines = [
      '<b>Я нейрокомментатор</b>',
      `⚠️ ${accountLabel(r.account, r.account_username)} не смог(ла) оставить комментарий в канале ${h(r.channel)}`,
      ...(r.error ? ['', `<b>Причина:</b> <i>${h(clip(r.error, 300))}</i>`] : []),
      ...(r.text ? ['', '<b>Текст, который не ушёл:</b>', `<blockquote>${h(clip(r.text, 600))}</blockquote>`] : []),
    ]
    try {
      await sendFeed(s, r, lines.join('\n'), handle?.client)
    } finally {
      await handle?.release().catch(() => {})
    }
  } catch (err) {
    console.error('[nc-monitor] лента:', errorText(err))
  }
}

/** Counts per account and channel since `since`. */
export async function buildNcReport(s: AppSettings, since: Date, title: string) {
  const [perAccount, perChannel] = await Promise.all([
    q<{ id: string; name: string; username: string | null; sent: number; failed: number }>(
      `select a.id, a.display_name as name, a.username,
              count(c.id) filter (where c.status = 'sent' and c.sent_at >= $1)::int as sent,
              count(c.id) filter (where c.status = 'failed' and c.updated_at >= $1)::int as failed
       from neurocomment_accounts na
       join telegram_accounts a on a.id = na.account_id
       left join neurocomment_comments c on c.account_id = na.account_id
       group by a.id, a.display_name, a.username order by sent desc, a.display_name`,
      [since],
    ),
    q<{ account_id: string; channel: string; n: number }>(
      `select c.account_id, coalesce(nullif(ch.title, ''), ch.link) as channel, count(*)::int as n
       from neurocomment_comments c
       join neurocomment_channels ch on ch.id = c.channel_id
       where c.status = 'sent' and c.sent_at >= $1
       group by 1, 2 order by 1, n desc`,
      [since],
    ),
  ])
  const total = perAccount.reduce((sum, a) => sum + a.sent, 0)
  const failed = perAccount.reduce((sum, a) => sum + a.failed, 0)
  const lines = [`📝 <b>${h(title)}</b>`, `<i>${h(s.workspaceName)}</i>`, '', `Всего комментариев: <b>${total}</b>${failed ? ` · не отправлено: ${failed}` : ''}`]
  if (!perAccount.length) lines.push('', 'Нейрокомментаторы не назначены')
  for (const a of perAccount) {
    lines.push('', `👤 ${accountLabel(a.name, a.username)} — ${pluralize(a.sent, ['комментарий', 'комментария', 'комментариев'])}`)
    const rows = perChannel.filter((r) => r.account_id === a.id)
    for (const r of rows) lines.push(`• ${h(r.channel)} — ${r.n}`)
    if (!rows.length) lines.push('• сегодня не писал(а)')
  }
  // A flaky database must not cost the whole report: the overview is an addition to it.
  lines.push(...channelsSummaryLines(await loadWatchedChannels().catch(() => [])))
  return lines.join('\n')
}

async function claimSlot(key: string, date: string) {
  const claimed = await q(
    `insert into alert_state (key, active, message) values ($1, false, $2)
     on conflict (key) do update set message = excluded.message, sent_at = now() where alert_state.message <> excluded.message
     returning key`,
    [key, date],
  )
  return claimed.length > 0
}

/** Once a day after the evening hour: who wrote how much and where, since local midnight. */
export async function runNcDailyReport(s: AppSettings) {
  const chatId = reportChatId(s)
  if (!chatId) return
  const tz = s.timezone || 'Europe/Moscow'
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ru-RU', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  )
  if (Number(parts.hour) < (s.summaryHour ?? 21)) return
  const date = `${parts.day}.${parts.month}.${parts.year}`
  if (!(await claimSlot('nc_daily_report', date))) return
  try {
    await sendHtml(s, chatId, await buildNcReport(s, await localDayStart(tz), `Нейрокомментинг за ${date}`))
  } catch (err) {
    await q(`update alert_state set message = '' where key = 'nc_daily_report'`)
    throw err
  }
}

/** Manual run: report for the last 24 hours right now. */
export async function sendNcReportNow(s: AppSettings) {
  const chatId = reportChatId(s)
  if (!chatId) throw new Error('Не указана группа для отчётов')
  await sendHtml(s, chatId, await buildNcReport(s, new Date(Date.now() - 24 * 3_600_000), 'Нейрокомментинг за последние 24 часа'))
}

/* ── Какие каналы слушаем: в работе, на паузе, выключены, с причинами ── */

interface WatchedChannel {
  campaign: string
  campaign_enabled: boolean
  title: string
  username: string | null
  key: string
  enabled: boolean
  paused: boolean
  reason: string | null
  owner: string | null
  members: number
  sent: number
  sent24: number
  failed: number
}

type ChannelState = 'active' | 'paused' | 'off'

const channelState = (c: WatchedChannel): ChannelState => (!c.enabled ? 'off' : c.paused ? 'paused' : 'active')

async function loadWatchedChannels() {
  return q<WatchedChannel>(
    `select p.name as campaign, p.enabled as campaign_enabled, coalesce(nullif(ch.title, ''), ch.link) as title, ch.username,
            lower(coalesce(ch.username, ch.link)) as key, ch.enabled, ch.paused_at is not null as paused,
            coalesce(nullif(ch.pause_reason, ''), nullif(ch.last_error, '')) as reason, o.display_name as owner,
            (select count(*)::int from neurocomment_memberships m where m.channel_id = ch.id) as members,
            (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.status = 'sent') as sent,
            (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.status = 'sent' and c.sent_at >= now() - interval '24 hours') as sent24,
            (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.status = 'failed') as failed
     from neurocomment_channels ch
     join neurocomment_campaigns p on p.id = ch.campaign_id
     left join telegram_accounts o on o.id = ch.account_id
     order by p.name, ch.enabled desc, (ch.paused_at is not null), sent desc, title`,
  )
}

function channelCounts(rows: WatchedChannel[]) {
  const count = (state: ChannelState) => rows.filter((c) => channelState(c) === state).length
  return { total: rows.length, active: count('active'), paused: count('paused'), off: count('off'), unique: new Set(rows.map((c) => c.key)).size }
}

const byCampaign = (rows: WatchedChannel[]) => {
  const groups = new Map<string, WatchedChannel[]>()
  for (const c of rows) groups.set(c.campaign, [...(groups.get(c.campaign) ?? []), c])
  return [...groups.entries()]
}

/** Short block for the daily report: how many channels are being listened to, per project. */
function channelsSummaryLines(rows: WatchedChannel[]) {
  if (!rows.length) return []
  const all = channelCounts(rows)
  const lines = ['', `📡 <b>Слушаем каналов:</b> ${all.active} из ${all.total}${all.paused ? ` · на паузе: ${all.paused}` : ''}${all.off ? ` · выключено: ${all.off}` : ''} · уникальных: ${all.unique}`]
  for (const [campaign, items] of byCampaign(rows)) {
    const n = channelCounts(items)
    lines.push(`• ${h(scenarioOf(campaign))} — в работе ${n.active} из ${n.total}${n.paused ? `, на паузе ${n.paused}` : ''}${n.off ? `, выключено ${n.off}` : ''}`)
  }
  return lines
}

const channelName = (c: WatchedChannel) => (c.username ? `<a href="${h(`https://t.me/${c.username}`)}">${h(clip(c.title, 60))}</a>` : h(clip(c.title.replace(/^https?:\/\/t\.me\//, ''), 60)))

/** Full list for the /channels command: every project, every channel, its state and the reason when it is not working. */
export async function buildNcChannelsReport(s: AppSettings) {
  const rows = await loadWatchedChannels()
  const all = channelCounts(rows)
  const lines = [
    `📡 <b>Каналы, которые слушает нейрокомментинг</b>`,
    `<i>${h(s.workspaceName)}</i>`,
    '',
    `Записей: <b>${all.total}</b> (уникальных каналов: ${all.unique}) · в работе: <b>${all.active}</b> · на паузе: ${all.paused} · выключено: ${all.off}`,
    `<i>Один канал может стоять в нескольких проектах: у каждого проекта свои аккаунты и сценарий.</i>`,
  ]
  if (!rows.length) lines.push('', 'Каналов пока нет')
  for (const [campaign, items] of byCampaign(rows)) {
    const n = channelCounts(items)
    lines.push('', `📁 <b>${h(scenarioOf(campaign))}</b>${items[0].campaign_enabled ? '' : ' <i>(проект выключен)</i>'} — в работе ${n.active} из ${n.total}`)
    for (const c of items.filter((x) => channelState(x) === 'active')) {
      const stats = `написано ${c.sent}${c.sent24 ? ` (+${c.sent24} за сутки)` : ''}${c.failed ? ` · ошибок ${c.failed}` : ''}`
      lines.push(`✅ ${channelName(c)} — ${stats} · в канале аккаунтов: ${c.members}${c.owner ? ` · ${h(c.owner)}` : ''}`)
    }
    for (const c of items.filter((x) => channelState(x) === 'paused')) {
      lines.push(`⏸ ${channelName(c)} — пауза${c.reason ? `: <i>${h(clip(c.reason, 110))}</i>` : ''}${c.sent ? ` · всего написано ${c.sent}` : ''}`)
    }
    for (const c of items.filter((x) => channelState(x) === 'off')) {
      lines.push(`⛔ ${channelName(c)} — выключен${c.reason ? `: <i>${h(clip(c.reason, 110))}</i>` : ''}`)
    }
  }
  return lines
}

/** The channels overview split to fit Telegram messages; used by the /channels bot command. */
export async function ncChannelsReportParts(s: AppSettings) {
  return chunkLines(await buildNcChannelsReport(s))
}

/** Manual run: the channels overview goes to the feed group right now. */
export async function sendNcChannelsNow(s: AppSettings) {
  for (const part of await ncChannelsReportParts(s)) {
    await sendHtml(s, FEED_CHAT_ID(), part, process.env.NC_FEED_BOT_ID?.trim())
  }
}

/* ── Просмотры постов в собственных каналах нейрокомментеров: всего, +за сутки, +за неделю ── */

const SNAPSHOT_EVERY_HOURS = 4
const OWN_CHANNEL_TITLE = 'Фонд Великое Отечество'
const MAX_POSTS_PER_CHANNEL = 50
const KEEP_SNAPSHOTS_DAYS = 60

/** A hung connection to one account must not stall the measurement of the others, nor every report after it. */
const ACCOUNT_TIMEOUT_MS = 45_000

const IS_NEUROCOMMENTER_SQL = `(a.role = 'neurocommenter' or exists (select 1 from neurocomment_accounts na where na.account_id = a.id))`
const IS_SPAMMER_SQL = `exists (select 1 from category_accounts ca where ca.account_id = a.id and ca.role = 'spammer')`

/** Neurocommenters (by role or by assignment to a project) and spammers of any category; the report tells them apart by role. */
const TRACKED_SQL = `(${IS_NEUROCOMMENTER_SQL} or ${IS_SPAMMER_SQL}) and a.status not in ('disconnected', 'auth_required')`

/**
 * Only the accounts that work for one category: its chatters, the neurocommenters of its projects, and those of
 * projects that are not tied to it but post their feed into the category's group. $1 is the category id.
 */
const IN_CATEGORY_SQL = `(
  exists (select 1 from category_accounts ca where ca.account_id = a.id and ca.category_id = $1::uuid and ca.role = 'spammer')
  or exists (
    select 1 from neurocomment_accounts na join neurocomment_campaigns nc on nc.id = na.campaign_id
    where na.account_id = a.id and (
      nc.category_id = $1::uuid
      or nullif(trim(nc.feed_chat_id), '') = (select nullif(trim(cat.chat_activity->>'reportChatId'), '') from categories cat where cat.id = $1::uuid)
    )
  )
)`

async function ownChannelAccounts() {
  return q<{ id: string }>(`select a.id from telegram_accounts a where ${TRACKED_SQL} order by a.display_name`)
}

function withTimeout<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`нет ответа от Telegram за ${Math.round(ms / 1000)} с`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

async function measureAccount(provider: ClientProvider, accountId: string, takenAt: Date) {
  const handle = await provider(accountId)
  try {
    const admined = await handle.client.invoke(new Api.channels.GetAdminedPublicChannels({}))
    const channel = admined.chats.find((c): c is Api.Channel => c instanceof Api.Channel && !!c.creator && c.broadcast === true && c.title.trim() === OWN_CHANNEL_TITLE)
    if (!channel) {
      console.error(`[nc-monitor] просмотры: у аккаунта ${accountId} нет публичного канала «${OWN_CHANNEL_TITLE}»`)
      return 0
    }
    const messages = await handle.client.getMessages(channel, { limit: MAX_POSTS_PER_CHANNEL })
    const posts = messages.flatMap((m) => (typeof m.views === 'number' ? [{ id: m.id, views: m.views }] : []))
    if (!posts.length) return 0
    await q(
      `insert into neurocomment_own_views (account_id, channel_tg_id, channel_username, post_id, views, taken_at)
       select $1, $2, $3, p, v, $4 from unnest($5::bigint[], $6::int[]) as t(p, v)`,
      [accountId, channel.id.toString(), channel.username ?? null, takenAt, posts.map((p) => p.id), posts.map((p) => p.views)],
    )
    return posts.length
  } finally {
    await handle.release()
  }
}

/**
 * Reads the view counters of the posts in each neurocommenter's own fund channel and stores one snapshot per post.
 * The worker passes its live connections: a second, short-lived connection to an account that is already online
 * competes with it for the same session. Returns how many posts were measured.
 */
export async function collectPostViews(provider: ClientProvider = ephemeralClients) {
  const takenAt = new Date()
  const accounts = await ownChannelAccounts()
  let saved = 0
  let failed = 0
  for (const { id: accountId } of accounts) {
    try {
      saved += await withTimeout(measureAccount(provider, accountId, takenAt), ACCOUNT_TIMEOUT_MS)
    } catch (err) {
      failed++
      const wait = floodWaitSeconds(err)
      console.error(`[nc-monitor] просмотры аккаунта ${accountId}:`, errorText(err))
      if (wait && wait <= 60) await sleep((wait + 1) * 1000)
    }
    await sleep(800)
  }
  await q(`delete from neurocomment_own_views where taken_at < now() - make_interval(days => $1)`, [KEEP_SNAPSHOTS_DAYS])
  return { saved, failed, accounts: accounts.length }
}

interface OwnViewsRow {
  name: string
  username: string | null
  roles: string
  channel_username: string | null
  total: number | null
  day_base: number | null
  week_base: number | null
  month_base: number | null
  first: number | null
  snapshots: number
}

const num = (n: number) => n.toLocaleString('ru-RU')

interface Gain {
  value: number
  /** Counted from the very first snapshot because there is not yet a full day/week of history. */
  partial: boolean
}

function gain(r: OwnViewsRow, base: number | null): Gain | null {
  if (r.total === null) return null
  if (base !== null) return { value: Math.max(0, r.total - base), partial: false }
  if (r.snapshots > 1 && r.first !== null) return { value: Math.max(0, r.total - r.first), partial: true }
  return null
}

const gainText = (g: Gain | null, label: string) => (g ? `+${num(g.value)} ${label}${g.partial ? '*' : ''}` : `${label}: первый замер`)

export type ViewsPeriod = 'daily' | 'weekly' | 'monthly'

const VIEWS_PERIODS: Record<ViewsPeriod, { base: 'day_base' | 'week_base' | 'month_base'; label: string; title: string }> = {
  daily: { base: 'day_base', label: 'за сутки', title: 'Дневной отчёт: просмотры постов' },
  weekly: { base: 'week_base', label: 'за неделю', title: 'Недельный отчёт: просмотры постов' },
  monthly: { base: 'month_base', label: 'за месяц', title: 'Месячный отчёт: просмотры постов' },
}

/** Views of the tracked accounts; with a category id, only of that category's accounts. */
export async function buildNcViewsReport(s: AppSettings, categoryId?: string, period?: ViewsPeriod) {
  const category = categoryId ? await q1<{ name: string }>('select name from categories where id = $1', [categoryId]) : null
  const rows = await q<OwnViewsRow>(
    `with series as (
       select account_id, taken_at, sum(views)::int as v, max(channel_username) as channel_username
       from neurocomment_own_views group by 1, 2
     )
     select a.display_name as name, a.username,
            concat_ws(', ', case when ${IS_NEUROCOMMENTER_SQL} then 'нейрокомментер' end, case when ${IS_SPAMMER_SQL} then 'чаттер' end) as roles,
            (select x.channel_username from series x where x.account_id = a.id order by x.taken_at desc limit 1) as channel_username,
            (select x.v from series x where x.account_id = a.id order by x.taken_at desc limit 1) as total,
            (select x.v from series x where x.account_id = a.id and x.taken_at <= now() - interval '22 hours' order by x.taken_at desc limit 1) as day_base,
            (select x.v from series x where x.account_id = a.id and x.taken_at <= now() - interval '6 days 22 hours' order by x.taken_at desc limit 1) as week_base,
            (select x.v from series x where x.account_id = a.id and x.taken_at <= now() - interval '29 days 22 hours' order by x.taken_at desc limit 1) as month_base,
            (select x.v from series x where x.account_id = a.id order by x.taken_at asc limit 1) as first,
            (select count(*)::int from series x where x.account_id = a.id) as snapshots
     from telegram_accounts a
     where ${TRACKED_SQL}${categoryId ? ` and ${IN_CATEGORY_SQL}` : ''}
     order by a.display_name`,
    categoryId ? [categoryId] : [],
  )
  const measured = rows.filter((r) => r.total !== null).sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
  const missing = rows.filter((r) => r.total === null)
  const sum = (items: Array<Gain | null>) => items.reduce((acc, g) => acc + (g?.value ?? 0), 0)
  let partial = false

  // Without a period (the /views command) the report shows both the day and the week.
  const shown: ViewsPeriod[] = period ? [period] : ['daily', 'weekly']
  const summary = (label: string, group: OwnViewsRow[]) => {
    const gains = Object.fromEntries(shown.map((p) => [p, group.map((r) => gain(r, r[VIEWS_PERIODS[p].base]))])) as Record<ViewsPeriod, Array<Gain | null>>
    const total = group.reduce((acc, r) => acc + (r.total ?? 0), 0)
    const parts = shown.filter((p) => gains[p].some(Boolean)).map((p) => ` · ${VIEWS_PERIODS[p].label}: <b>+${num(sum(gains[p]))}</b>`)
    return { gains, line: `${label}: <b>${num(total)}</b>${parts.join('')}` }
  }

  const tz = s.timezone || 'Europe/Moscow'
  const day = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' })
  const now = new Date()
  const range = period && period !== 'daily' ? `${day.format(new Date(now.getTime() - (period === 'weekly' ? 6 : 29) * 86_400_000))} – ${day.format(now)}` : day.format(now)
  const title = `👁 <b>${period ? VIEWS_PERIODS[period].title : 'Просмотры постов в своих каналах'}</b> · ${range}`
  const lines = [title, `<i>${h(s.workspaceName)}${category ? ` · ${h(category.name)}` : ''}</i>`, '', summary('Всего', measured).line]
  if (!measured.length) lines.push('', 'Замеров пока нет: они появятся после первого сбора.')
  // Spammers and neurocommenters are counted apart: each role has its own total.
  const isSpammer = (r: OwnViewsRow) => r.roles.includes('чаттер')
  for (const [title, group] of [
    ['Нейрокомментеры', measured.filter((r) => !isSpammer(r))],
    ['Чаттеры', measured.filter(isSpammer)],
  ] as const) {
    if (!group.length) continue
    const { gains, line } = summary(`<b>${title}</b>`, group)
    lines.push('', line)
    group.forEach((r, i) => {
      if (shown.some((p) => gains[p][i]?.partial)) partial = true
      const channel = r.channel_username ? ` · <a href="${h(`https://t.me/${r.channel_username}`)}">канал</a>` : ''
      lines.push(`• ${accountLabel(r.name, r.username)}${channel} — <b>${num(r.total ?? 0)}</b> · ${shown.map((p) => gainText(gains[p][i], VIEWS_PERIODS[p].label)).join(' · ')}`)
    })
  }
  if (partial) lines.push('', '<i>* считается с первого замера: полных суток или недели истории ещё нет</i>')
  if (missing.length) lines.push('', `<i>Нет замеров (нет своего канала «${h(OWN_CHANNEL_TITLE)}»): ${missing.map((r) => `${h(r.name)} [${h(r.roles)}]`).join(', ')}</i>`)
  return lines
}

/** Telegram caps a message at 4096 characters, so a long list goes out in parts. */
function chunkLines(lines: string[], limit = 3800) {
  const parts: string[] = []
  let current = ''
  for (const line of lines) {
    if (current && current.length + line.length + 1 > limit) {
      parts.push(current)
      current = ''
    }
    current += `${current ? '\n' : ''}${line}`
  }
  if (current) parts.push(current)
  return parts
}

/** The report from the stored snapshots, split to fit Telegram messages; used by the /views bot command. */
export async function ncViewsReportParts(s: AppSettings, categoryId?: string, period?: ViewsPeriod) {
  return chunkLines(await buildNcViewsReport(s, categoryId, period))
}

async function sendViewsReport(s: AppSettings, provider: ClientProvider) {
  const freshest = await q1<{ fresh: boolean }>(`select coalesce(max(taken_at) > now() - interval '90 minutes', false) as fresh from neurocomment_own_views`)
  if (!freshest?.fresh) await collectPostViews(provider)
  for (const part of chunkLines(await buildNcViewsReport(s))) {
    await sendHtml(s, FEED_CHAT_ID(), part, process.env.NC_FEED_BOT_ID?.trim())
  }
}

/** Manual run: fresh snapshot and the report right now, regardless of the schedule. */
export async function sendNcViewsNow(s: AppSettings, provider: ClientProvider = ephemeralClients) {
  await collectPostViews(provider)
  await sendViewsReport(s, provider)
}

async function slotTaken(key: string, value: string) {
  return Boolean(await q1(`select 1 from alert_state where key = $1 and message = $2`, [key, value]))
}

/**
 * Snapshots every few hours, and once a day after the evening hour the report goes to the feed group.
 * The day's report is marked as sent only after it went out: a worker restart (auto-update) or a hang in the middle
 * used to leave the day claimed, and that day's report was silently lost.
 */
export async function runNcViewsJobs(s: AppSettings, provider: ClientProvider) {
  const tz = s.timezone || 'Europe/Moscow'
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ru-RU', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  )
  const hour = Number(parts.hour)
  const date = `${parts.day}.${parts.month}.${parts.year}`

  const block = `${date} ${Math.floor(hour / SNAPSHOT_EVERY_HOURS)}`
  if (!(await slotTaken('nc_views_snapshot', block))) {
    const { failed, accounts } = await collectPostViews(provider)
    // A run where every account errored (missing table, DB or Telegram outage) must not use up the block:
    // the next minute retries instead of leaving the day without data.
    if (!accounts || failed < accounts) await claimSlot('nc_views_snapshot', block)
  }

  if (hour >= (s.summaryHour ?? 21) && !(await slotTaken('nc_views_report', date))) {
    await sendViewsReport(s, provider)
    await claimSlot('nc_views_report', date)
  }
}
