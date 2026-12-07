import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { normalizeInvite } from '../growth-settings'
import { explainError, humanizeError } from '../error-explain'
import { localDayStart } from './ai-usage'
import { botPin, botSend, botUnpin, escapeHtml } from './bot'
import { botForCategory } from './bots'
import { buildAgentReport } from './category-agent'
import { errorText, logEvent } from './events'
import { ncViewsReportParts } from './nc-monitor'

export type ReportPeriod = 'daily' | 'weekly' | 'monthly'

/** How many days back the report reaches, today included. */
const PERIOD_DAYS: Record<ReportPeriod, number> = { daily: 1, weekly: 7, monthly: 30 }
const PERIOD_LABEL: Record<ReportPeriod, string> = { daily: 'За день', weekly: 'За неделю', monthly: 'За месяц' }

export interface ReportRow {
  category_id: ID
  bot_id: ID | null
  chat_id: string
  topic_id: number | null
  period: ReportPeriod
  agent_enabled: boolean
}

export const BAN_RE = /USER_DEACTIVATED|PHONE_NUMBER_BANNED|AUTH_KEY_UNREGISTERED|SESSION_REVOKED|banned/i

const pct = (n: number, total: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '—')

function list(names: string[], empty = 'никого') {
  if (names.length === 0) return empty
  return names.length > 6 ? `${names.slice(0, 6).join(', ')} и ещё ${names.length - 6}` : names.join(', ')
}

const ROLE_LABELS: Record<string, string> = {
  parser: 'парсер',
  inviter: 'инвайтер',
  sender: 'отправитель',
  spammer: 'комментатор',
  neurocommenter: 'нейрокомментатор',
  assigned: 'в работе',
}
const ROLE_ORDER = ['parser', 'inviter', 'sender', 'spammer', 'neurocommenter', 'assigned']

export interface CategoryAccount {
  id: ID
  name: string
  status: string
  last_error: string | null
  username: string | null
  phone: string | null
  telegram_id: string | null
  roles: string[]
  chats: number
  spam_status: string | null
  limited_until: Date | null
  /** First check of the current unbroken run of spam-blocked checks, i.e. roughly when the block began. */
  limited_since: Date | null
}

/** Latest spam check plus the start of the current spam-block streak (limited checks since the last clean one). */
const SPAM_JOIN = `
  left join lateral (select s.status, s.limited_until from account_spam_checks s where s.account_id = a.id order by s.checked_at desc limit 1) sc on true
  left join lateral (
    select min(s.checked_at) as since from account_spam_checks s
     where s.account_id = a.id and s.status = 'limited'
       and s.checked_at > coalesce((select max(c.checked_at) from account_spam_checks c where c.account_id = a.id and c.status = 'clean'), '-infinity'::timestamptz)
  ) sl on true`
const SPAM_COLS = 'sc.status as spam_status, sc.limited_until, sl.since as limited_since'

/** Link that opens the account's Telegram profile: by username when it has one, otherwise by numeric id. */
function accountUrl(a: { username: string | null; telegram_id: string | null }) {
  const username = a.username?.replace(/^@/, '').trim()
  if (username) return `https://t.me/${username}`
  return a.telegram_id ? `tg://user?id=${a.telegram_id}` : null
}

function nameLink(name: string, url: string | null) {
  const label = escapeHtml(name)
  return url ? `<a href="${escapeHtml(url)}">${label}</a>` : label
}

const accountLink = (a: CategoryAccount) => nameLink(a.name, accountUrl(a))

/**
 * Accounts that are assigned to the category with an active role: commenters, neurocommenters, inviters and senders.
 * Parsers and accounts that merely read the category's chats are not part of the category's roster, so they never
 * appear in its reports or alerts.
 */
export async function categoryAccounts(categoryId: ID): Promise<CategoryAccount[]> {
  return q<CategoryAccount>(
    `with roles as (
       select ca.account_id, ca.role from category_accounts ca where ca.category_id = $1 and ca.role <> 'parser'
       union all
       select x::uuid, 'inviter' from categories c, jsonb_array_elements_text(coalesce(c.invite_settings->'accountIds', '[]'::jsonb)) x
        where c.id = $1 and x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       union all
       select na.account_id, 'neurocommenter' from neurocomment_accounts na join neurocomment_campaigns nc on nc.id = na.campaign_id
        where nc.category_id = $1
       union all
       select cra.account_id,
              case when exists (select 1 from neurocomment_accounts na join neurocomment_campaigns nc on nc.id = na.campaign_id
                                 where na.account_id = cra.account_id and nc.enabled) then 'neurocommenter' else 'assigned' end
         from category_report_accounts cra where cra.category_id = $1
     )
     select a.id, a.display_name as name, a.status, a.last_error, a.username, a.phone, a.telegram_id::text as telegram_id,
            array_agg(distinct r.role) as roles,
            (select count(*)::int from telegram_chats c where c.category_id = $1 and c.account_id = a.id and c.status = 'active') as chats,
            ${SPAM_COLS}
       from roles r join telegram_accounts a on a.id = r.account_id
       ${SPAM_JOIN}
      group by a.id, sc.status, sc.limited_until, sl.since
      order by a.display_name`,
    [categoryId],
  )
}

/**
 * Accounts of enabled neurocomment projects that are not linked to any category. A category can be linked to only one
 * project, so extra projects for the same client stay unlinked and their accounts would otherwise never be reported.
 */
export async function unlinkedNeurocommenters(): Promise<(CategoryAccount & { campaign: string })[]> {
  return q<CategoryAccount & { campaign: string }>(
    `select a.id, a.display_name as name, a.status, a.last_error, a.username, a.phone, a.telegram_id::text as telegram_id,
            array['neurocommenter']::text[] as roles, 0 as chats, ${SPAM_COLS},
            string_agg(distinct nc.name, ', ') as campaign
       from neurocomment_accounts na
       join neurocomment_campaigns nc on nc.id = na.campaign_id and nc.category_id is null and nc.enabled
       join telegram_accounts a on a.id = na.account_id
              and not exists (select 1 from category_report_accounts cra where cra.account_id = a.id)
       ${SPAM_JOIN}
      group by a.id, sc.status, sc.limited_until, sl.since
      order by a.display_name`,
  )
}

export interface AccountOutput {
  chat_sent: number
  chat_failed: number
  nc_sent: number
  nc_failed: number
  lead_sent: number
  lead_failed: number
  invites: number
  invite_failed: number
  last_failure: string | null
}

const NO_OUTPUT: AccountOutput = { chat_sent: 0, chat_failed: 0, nc_sent: 0, nc_failed: 0, lead_sent: 0, lead_failed: 0, invites: 0, invite_failed: 0, last_failure: null }

/** What each account actually sent since the given moment, across every kind of work, plus the latest failure reason. */
export async function accountOutputs(ids: ID[], since: Date): Promise<Map<ID, AccountOutput>> {
  if (!ids.length) return new Map()
  const rows = await q<AccountOutput & { id: ID }>(
    `select a.id,
            (select count(*)::int from chat_activity_posts p where p.account_id = a.id and p.status = 'sent' and p.created_at >= $2) as chat_sent,
            (select count(*)::int from chat_activity_posts p where p.account_id = a.id and p.status = 'failed' and p.created_at >= $2) as chat_failed,
            (select count(*)::int from neurocomment_comments x where x.account_id = a.id and x.status = 'sent' and x.sent_at >= $2) as nc_sent,
            (select count(*)::int from neurocomment_comments x where x.account_id = a.id and x.status = 'failed' and x.updated_at >= $2) as nc_failed,
            (select count(*)::int from outgoing_messages o where o.sender_account_id = a.id and o.status = 'sent' and o.sent_at >= $2) as lead_sent,
            (select count(*)::int from outgoing_messages o where o.sender_account_id = a.id and o.status = 'failed' and o.created_at >= $2) as lead_failed,
            (select count(*)::int from invite_tasks t where t.account_id = a.id and t.status = 'done' and t.done_at >= $2) as invites,
            (select count(*)::int from invite_tasks t where t.account_id = a.id and t.status = 'failed' and t.done_at >= $2) as invite_failed,
            (select z.e from (
               select o.error as e, o.created_at as at from outgoing_messages o
                where o.sender_account_id = a.id and o.status = 'failed' and o.created_at >= $2 and coalesce(o.error, '') <> ''
               union all
               select x.error, x.updated_at from neurocomment_comments x
                where x.account_id = a.id and x.status = 'failed' and x.updated_at >= $2 and coalesce(x.error, '') <> ''
               union all
               select t.error, t.done_at from invite_tasks t
                where t.account_id = a.id and t.status = 'failed' and t.done_at >= $2 and coalesce(t.error, '') <> ''
               union all
               select p.note, p.created_at from chat_activity_posts p
                where p.account_id = a.id and p.status = 'failed' and p.created_at >= $2 and coalesce(p.note, '') <> ''
             ) z order by z.at desc limit 1) as last_failure
       from telegram_accounts a where a.id = any($1::uuid[])`,
    [ids, since],
  )
  return new Map(rows.map(({ id, ...o }) => [id, o]))
}

const sentTotal = (o: AccountOutput) => o.chat_sent + o.nc_sent + o.lead_sent + o.invites
const failedTotal = (o: AccountOutput) => o.chat_failed + o.nc_failed + o.lead_failed + o.invite_failed

function plural(n: number, forms: [string, string, string]) {
  const m10 = n % 10
  const m100 = n % 100
  const form = m10 === 1 && m100 !== 11 ? 0 : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 1 : 2
  return `${n.toLocaleString('ru-RU')} ${forms[form]}`
}

function outputText(o: AccountOutput) {
  return [
    o.chat_sent ? plural(o.chat_sent, ['сообщение в чатах', 'сообщения в чатах', 'сообщений в чатах']) : '',
    o.nc_sent ? plural(o.nc_sent, ['комментарий под постами', 'комментария под постами', 'комментариев под постами']) : '',
    o.lead_sent ? plural(o.lead_sent, ['ответ лиду', 'ответа лидам', 'ответов лидам']) : '',
    o.invites ? plural(o.invites, ['инвайт', 'инвайта', 'инвайтов']) : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Accounts that are not assigned anywhere: no role in any category, not on an invite list, not in a neurocomment
 * campaign and without a work category. Paused accounts are left out because they were stopped on purpose.
 */
export async function idleAccounts(): Promise<CategoryAccount[]> {
  return q<CategoryAccount>(
    `select a.id, a.display_name as name, a.status, a.last_error, a.username, a.phone, a.telegram_id::text as telegram_id,
            '{}'::text[] as roles, 0 as chats, ${SPAM_COLS}
       from telegram_accounts a
       ${SPAM_JOIN}
      where a.status <> 'paused' and a.work_category_id is null
        and not exists (select 1 from category_accounts ca where ca.account_id = a.id)
        and not exists (select 1 from neurocomment_accounts na where na.account_id = a.id)
        and not exists (
          select 1 from categories c, jsonb_array_elements_text(coalesce(c.invite_settings->'accountIds', '[]'::jsonb)) x
           where x = a.id::text
        )
      order by a.display_name`,
  )
}

export type AccountState = 'ok' | 'spam' | 'banned' | 'auth' | 'error' | 'paused'

export function accountState(a: CategoryAccount, tz: string): { state: AccountState; text: string } {
  const broken = a.status === 'auth_required' || a.status === 'error'
  if (broken && BAN_RE.test(a.last_error ?? '')) return { state: 'banned', text: 'бан или отозванная сессия' }
  if (a.status === 'auth_required') return { state: 'auth', text: 'слетела сессия, нужен повторный вход' }
  if (a.status === 'error') return { state: 'error', text: `ошибка${a.last_error ? `: ${humanizeError(a.last_error).slice(0, 220)}` : ''}` }
  const until = a.limited_until ? new Date(a.limited_until) : null
  if (a.spam_status === 'limited' && (!until || until.getTime() > Date.now())) {
    const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    const day = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit' })
    const since = a.limited_since ? ` с ${day.format(new Date(a.limited_since))}` : ''
    return { state: 'spam', text: until ? `спамблок${since} до ${fmt.format(until)}` : `спамблок${since}, дату снятия Telegram не назвал` }
  }
  if (a.status === 'paused') return { state: 'paused', text: 'на паузе' }
  return { state: 'ok', text: 'работает' }
}

function rolesText(a: CategoryAccount) {
  return ROLE_ORDER.filter((r) => a.roles.includes(r))
    .filter((r, _, all) => r !== 'assigned' || all.length === 1)
    .map((r) => ROLE_LABELS[r])
    .join(', ')
}

const STATE_ICON: Record<AccountState, string> = { ok: '🟢', paused: '⏸', spam: '🟠', banned: '🔴', auth: '🔴', error: '🔴' }

/** Report sections in display order; an account is listed once, under the first of its roles found here. */
const ROLE_GROUPS: { role: string; title: string; icon: string }[] = [
  { role: 'spammer', title: 'Комментаторы', icon: '💬' },
  { role: 'neurocommenter', title: 'Нейрокомментаторы', icon: '🤖' },
  { role: 'inviter', title: 'Инвайтеры', icon: '📨' },
  { role: 'sender', title: 'Отправители', icon: '✉️' },
]

const MAX_IDLE_LINES = 25

const primaryRole = (a: CategoryAccount) => ROLE_GROUPS.find((g) => a.roles.includes(g.role))?.role ?? 'assigned'

function accountLine(a: CategoryAccount, primary: string) {
  const extra = ROLE_ORDER.filter((r) => r !== primary && r !== 'assigned' && a.roles.includes(r)).map((r) => ROLE_LABELS[r])
  return [extra.length ? `также ${extra.join(', ')}` : '', a.chats ? `состоит в ${plural(a.chats, ['чате', 'чатах', 'чатах'])}` : '']
    .filter(Boolean)
    .join(' · ')
}

/** Icon that reflects real work: a healthy account that sent nothing in the period is yellow, not green. */
const workIcon = (state: AccountState, out: AccountOutput) => (state === 'ok' && sentTotal(out) === 0 ? '🟡' : STATE_ICON[state])

/** Lines under an account's name: what it did, what failed and why, and its problem if it has one. */
function workLines(s: { acc: CategoryAccount; state: AccountState; text: string }, out: AccountOutput, extra: string) {
  const h = escapeHtml
  const done = outputText(out)
  const failed = failedTotal(out)
  return [
    `      ${done ? `Сделал: <b>${h(done)}</b>` : '<i>За период ничего не отправил</i>'}`,
    ...(failed ? [`      ❌ Не ушло: ${failed}${out.last_failure ? ` — ${h(humanizeError(out.last_failure).slice(0, 160))}` : ''}`] : []),
    ...(extra ? [`      <i>${h(extra)}</i>`] : []),
    ...(s.state === 'ok' ? [] : [`      ⚠️ <b>${h(s.text)}</b>`]),
  ]
}

/** @username and a tap-to-copy phone number, so the account can be found in Telegram or logged into again. */
function contactHtml(a: CategoryAccount) {
  const digits = (a.phone ?? '').replace(/\D/g, '')
  return [a.username ? `@${escapeHtml(a.username)}` : '', digits ? `<code>+${digits}</code>` : ''].filter(Boolean).join(' · ')
}

/** Stable fingerprint of an account's roles, used to notice role changes between cycles. */
const rolesKey = (roles: string[]) => ROLE_ORDER.filter((r) => roles.includes(r)).join(',')
const rolesLabel = (key: string) => key.split(',').filter(Boolean).map((r) => ROLE_LABELS[r] ?? r).join(', ') || 'без роли'

export interface ReportWindow {
  since: Date
  label: string
}

export async function buildCategoryReport(categoryId: ID, period: ReportPeriod, tz: string, window?: ReportWindow) {
  const since = window?.since ?? (await localDayStart(tz, PERIOD_DAYS[period] - 1))
  const [cat, funnel, apps, votes, chats, top, silent, accounts, operators, invites, perInviter, inviteError] = await Promise.all([
    q1<{ name: string; status: string; invite_settings: unknown }>('select name, status, invite_settings from categories where id = $1', [categoryId]),
    q1<{ received: number; passed: number; rejected: number; errors: number }>(
      `select count(*)::int as received, count(*) filter (where r.filter_passed)::int as passed,
              count(*) filter (where r.outcome = 'ai1_rejected')::int as rejected,
              count(*) filter (where r.outcome = 'error')::int as errors
       from incoming_messages m join processing_results r on r.message_id = m.id
       where m.category_id = $1 and m.received_at >= $2`,
      [categoryId, since],
    ),
    q1<{ total: number; fresh: number; in_progress: number; done: number; dismissed: number }>(
      `select count(*)::int as total, count(*) filter (where status = 'new')::int as fresh,
              count(*) filter (where status = 'in_progress')::int as in_progress,
              count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'dismissed')::int as dismissed
       from applications where category_id = $1 and created_at >= $2`,
      [categoryId, since],
    ),
    q1<{ up: number; down: number }>(
      `select count(*) filter (where human_relevant)::int as up, count(*) filter (where not human_relevant)::int as down
       from ai_feedback where category_id = $1 and updated_at >= $2`,
      [categoryId, since],
    ),
    q1<{ total: number; active: number }>(
      `select count(*)::int as total, count(*) filter (where status = 'active')::int as active from telegram_chats where category_id = $1`,
      [categoryId],
    ),
    q<{ title: string; n: number }>(
      `select c.title, count(*)::int as n from applications ap join telegram_chats c on c.id = ap.chat_id
       where ap.category_id = $1 and ap.created_at >= $2 and ap.status <> 'dismissed'
       group by c.title order by n desc limit 5`,
      [categoryId, since],
    ),
    q1<{ n: number }>(
      `select count(*)::int as n from telegram_chats c
       where c.category_id = $1 and c.status = 'active'
         and not exists (select 1 from incoming_messages m where m.chat_id = c.id and m.received_at >= $2)`,
      [categoryId, since],
    ),
      categoryAccounts(categoryId),

    q<{ name: string; n: number }>(
      `select reacted_by as name, count(*)::int as n from ai_feedback
       where category_id = $1 and updated_at >= $2 and coalesce(reacted_by, '') <> ''
       group by reacted_by order by n desc limit 8`,
      [categoryId, since],
    ),
    q1<{ done: number; skipped: number; failed: number; pending: number }>(
      `select count(*) filter (where status = 'done' and done_at >= $2)::int as done,
              count(*) filter (where status = 'skipped' and done_at >= $2)::int as skipped,
              count(*) filter (where status = 'failed' and done_at >= $2)::int as failed,
              count(*) filter (where status = 'pending')::int as pending
       from invite_tasks where category_id = $1`,
      [categoryId, since],
    ),
    q<{ name: string; n: number }>(
      `select a.display_name as name, count(*)::int as n from invite_tasks t join telegram_accounts a on a.id = t.account_id
       where t.category_id = $1 and t.status = 'done' and t.done_at >= $2 group by a.display_name order by n desc`,
      [categoryId, since],
    ),
    q1<{ error: string }>(
      `select error from invite_tasks where category_id = $1 and coalesce(error, '') <> '' and status in ('pending', 'failed')
       order by coalesce(done_at, next_attempt_at) desc limit 1`,
      [categoryId],
    ),
  ])
  if (!cat) throw new Error('Категория не найдена')

  const rosterIds = new Set(accounts.map((x) => x.id))
  const outside = (await unlinkedNeurocommenters()).filter((x) => !rosterIds.has(x.id))
  const outputs = await accountOutputs([...accounts, ...outside].map((x) => x.id), since)
  const outputOf = (id: ID) => outputs.get(id) ?? NO_OUTPUT

  const kicked = accounts.length
    ? await q1<{ n: number }>(
        `select count(*)::int as n from catalog_assignments where state = 'kicked' and left_at >= $2 and account_id = any($1::uuid[])`,
        [accounts.map((a) => a.id), since],
      )
    : null

  const f = funnel ?? { received: 0, passed: 0, rejected: 0, errors: 0 }
  const a = apps ?? { total: 0, fresh: 0, in_progress: 0, done: 0, dismissed: 0 }
  const v = votes ?? { up: 0, down: 0 }
  const inv = invites ?? { done: 0, skipped: 0, failed: 0, pending: 0 }
  const invite = normalizeInvite(cat.invite_settings)
  const day = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' })
  const range = period === 'daily' ? day.format(new Date()) : `${day.format(since)} – ${day.format(new Date())}`

  const states = accounts.map((acc) => ({ acc, ...accountState(acc, tz) }))

  const h = escapeHtml
  const num = (n: number) => n.toLocaleString('ru-RU')
  const periodLine = window ? `${window.label} · ${range}` : `${PERIOD_LABEL[period]} · ${range}`
  const outsideStates = outside.map((acc) => ({ acc, ...accountState(acc, tz) }))
  const everyone = [...states, ...outsideStates]
  const worked = everyone.filter((s) => sentTotal(outputOf(s.acc.id)) > 0).length
  const silentOk = everyone.filter((s) => s.state === 'ok' && sentTotal(outputOf(s.acc.id)) === 0).length
  const everyoneCount = (st: AccountState) => everyone.filter((s) => s.state === st).length
  const summary = [
    everyoneCount('spam') && `спамблок ${everyoneCount('spam')}`,
    everyoneCount('banned') && `бан ${everyoneCount('banned')}`,
    everyoneCount('auth') && `нужен вход ${everyoneCount('auth')}`,
    everyoneCount('error') && `ошибка ${everyoneCount('error')}`,
    everyoneCount('paused') && `на паузе ${everyoneCount('paused')}`,
    silentOk && `исправны, но ничего не сделали ${silentOk}`,
  ].filter(Boolean)

  const memberLines = (members: typeof everyone, extraOf: (s: (typeof everyone)[number]) => string) =>
    members.flatMap((s, i) => {
      const out = outputOf(s.acc.id)
      const contact = contactHtml(s.acc)
      return [
        ...(i ? [''] : []),
        `${workIcon(s.state, out)} <b>${accountLink(s.acc)}</b>${contact ? ` · ${contact}` : ''}`,
        ...workLines(s, out, extraOf(s)),
      ]
    })
  const groupHeader = (icon: string, title: string, members: typeof everyone) => {
    const w = members.filter((s) => sentTotal(outputOf(s.acc.id)) > 0).length
    return `${icon} <b>${title}</b> · реально работали ${w} из ${members.length}`
  }

  const lines = [
    `📊 <b>${h(cat.name)}</b>${cat.status === 'paused' ? '  ⏸ <i>категория на паузе</i>' : ''}`,
    `<i>${h(periodLine)}</i>`,
    '',
    everyone.length
      ? `<b>Аккаунты: реально работали ${worked} из ${everyone.length}</b>`
      : `<b>Аккаунты</b>  <i>на категорию никто не назначен</i>`,
    ...(summary.length ? [`<i>${summary.join(' · ')}</i>`] : []),
    `<i>🟢 отправлял · 🟡 исправен, но ничего не отправил · 🟠 спамблок · 🔴 не работает</i>`,
    ...(kicked?.n ? [`🚪 Исключили из чатов: <b>${kicked.n}</b>`] : []),
    ...ROLE_GROUPS.flatMap((g) => {
      const members = states.filter((s) => primaryRole(s.acc) === g.role)
      if (!members.length) return []
      return ['', '━━━━━━━━━━━━━━━', groupHeader(g.icon, g.title, members), ...memberLines(members, (s) => accountLine(s.acc, g.role))]
    }),
    ...(outsideStates.length
      ? [
          '',
          '━━━━━━━━━━━━━━━',
          groupHeader('🤖', 'Нейрокомментинг в проектах без категории', outsideStates),
          '<i>Эти проекты не привязаны ни к одной категории, поэтому их аккаунтов нет в разделах выше</i>',
          ...memberLines(outsideStates, (s) => {
            const campaign = outside.find((x) => x.id === s.acc.id)?.campaign
            return campaign ? `проект «${campaign}»` : ''
          }),
        ]
      : []),
  ]

  const idle = (await idleAccounts()).map((acc) => ({ acc, ...accountState(acc, tz) }))
  if (idle.length) {
    lines.push(
      '',
      '━━━━━━━━━━━━━━━',
      `😴 <b>Стоят без дела</b> · ${idle.length}`,
      '<i>Не назначены ни на одну категорию и ничего не делают</i>',
      ...idle.slice(0, MAX_IDLE_LINES).map((s) => {
        const contact = contactHtml(s.acc)
        return `${STATE_ICON[s.state]} ${accountLink(s.acc)}${contact ? ` · ${contact}` : ''}${s.state === 'ok' ? '' : ` — <i>${h(s.text)}</i>`}`
      }),
      ...(idle.length > MAX_IDLE_LINES ? [`<i>…и ещё ${idle.length - MAX_IDLE_LINES}</i>`] : []),
    )
  }

  if (invite.enabled || inv.done + inv.skipped + inv.failed + inv.pending > 0) {
    lines.push(
      '',
      `📨 <b>Инвайт</b>${invite.target ? ` → ${h(invite.target)}` : ''}${invite.enabled ? '' : '  ⏸ <i>выключен</i>'}`,
      `Приглашено <b>${inv.done}</b> · пропущено ${inv.skipped} · ошибок ${inv.failed} · в очереди ${inv.pending}`,
    )
    if (period === 'daily' && invite.dailyLimitPerAccount > 0) {
      const inviters = states.filter((s) => s.acc.roles.includes('inviter'))
      if (inviters.length) {
        const byName = new Map(perInviter.map((p) => [p.name, p.n]))
        lines.push(...inviters.map((s) => `   • ${accountLink(s.acc)} — ${byName.get(s.acc.name) ?? 0} из ${invite.dailyLimitPerAccount} в день`))
      }
    } else if (perInviter.length) {
      const byAccountName = new Map(accounts.map((x) => [x.name, x]))
      lines.push(...perInviter.map((p) => {
        const acc = byAccountName.get(p.name)
        return `   • ${acc ? accountLink(acc) : h(p.name)} — ${p.n}`
      }))
    }
    const [invited, skipReasons] = await Promise.all([
      q<{ account: string | null; account_username: string | null; author_name: string | null; author_username: string | null; target: string; source_chat: string | null; link: boolean }>(
        `select a.display_name as account, a.username as account_username, m.author_name, m.author_username, t.target, ch.title as source_chat,
                (t.mode <> 'add' or t.error is not null) as link
         from invite_tasks t left join telegram_accounts a on a.id = t.account_id
         left join applications ap on ap.id = t.application_id
         left join incoming_messages m on m.id = coalesce(t.message_id, ap.message_id)
         left join telegram_chats ch on ch.id = m.chat_id
         where t.category_id = $1 and t.status = 'done' and t.done_at >= $2 order by t.done_at desc limit 16`,
        [categoryId, since],
      ),
      q<{ error: string; n: number }>(
        `select left(error, 120) as error, count(*)::int as n from invite_tasks
         where category_id = $1 and status in ('skipped', 'failed') and done_at >= $2 and coalesce(error, '') <> ''
         group by 1 order by n desc limit 3`,
        [categoryId, since],
      ),
    ])
    if (invited.length) {
      const multiTarget = new Set(invited.map((i) => i.target)).size > 1 || (invite.target && invited[0].target !== invite.target)
      lines.push('', '<b>Кого пригласили</b>')
      for (const i of invited.slice(0, 15)) {
        lines.push(
          `• ${i.account_username ? `@${h(i.account_username)}` : h(i.account ?? '—')} → ${i.author_username ? `@${h(i.author_username)}` : h(i.author_name?.trim() || 'без имени')}${i.link ? ' (ссылкой)' : ''}${multiTarget ? `, ${h(i.target)}` : ''}${i.source_chat ? `, из «${h(i.source_chat)}»` : ''}`,
        )
      }
      if (inv.done > 15) lines.push(`<i>…и ещё ${inv.done - 15}</i>`)
    }
    if (skipReasons.length) {
      lines.push('', '<b>Почему пропущены</b>', ...skipReasons.map((s) => `• ${h(explainError(s.error)?.title ?? s.error)} — ${s.n}`))
    }
    if (inviteError?.error) lines.push(`⚠️ Последняя проблема: ${h(humanizeError(inviteError.error).slice(0, 300))}`)
  }

  lines.push(
    '',
    `🎯 <b>Заявки: ${a.total}</b>`,
    ...(a.total ? [`Новые ${a.fresh} · в работе ${a.in_progress} · готово ${a.done} · отклонено ${a.dismissed}`] : []),
    ...(v.up + v.down ? [`Оценки операторов: 👍 ${v.up} · 👎 ${v.down} (${pct(v.down, v.up + v.down)} отклонено)`] : []),
    ...(operators.length ? [`Операторы: ${h(list(operators.map((o) => `${o.name} (${o.n})`)))}`] : []),
    '',
    `🔎 <b>Отбор сообщений</b>`,
    `Пришло: <b>${num(f.received)}</b>`,
    `Прошли фильтр: <b>${num(f.passed)}</b> (${pct(f.passed, f.received)})`,
    `Отказов AI: ${num(f.rejected)}${f.errors ? ` · ошибок обработки: ${f.errors}` : ''}`,
    '',
    `💬 <b>Чаты</b>`,
    `В мониторинге ${chats?.active ?? 0} из ${chats?.total ?? 0}${silent?.n ? ` · молчали за период: ${silent.n}` : ''}`,
  )
  if (top.length) {
    lines.push('', '🏆 <b>Чаты с заявками</b>')
    top.forEach((t, i) => lines.push(`${i + 1}. ${h(t.title)} — <b>${t.n}</b>`))
  }
  return lines.join('\n')
}

export interface SendReportOptions {
  /** The by-role report is already delivered to the common reports group by another job. */
  skipRole?: boolean
  /** Answer to a command: everything goes to the asking chat instead of being split between groups. */
  here?: boolean
}

/**
 * The category's own group gets only the post-views report. The by-role report (commenters, neurocommenters, spam
 * blocks) goes to the common reports group; without one it stays in the category group so it is not lost.
 */
export async function sendCategoryReport(row: ReportRow, tz: string, window?: ReportWindow, opts: SendReportOptions = {}) {
  if (!row.chat_id.trim()) throw new Error('Не указана группа для отчёта')
  const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
  if (!settings) throw new Error('Настройки не найдены')
  const own = { chatId: row.chat_id.trim(), topicId: row.topic_id }
  const commonChat = settings.summaryChatId?.trim()
  const common = commonChat && !opts.here ? { chatId: commonChat, topicId: settings.summaryTopicId ?? null } : null

  if (!opts.skipRole) {
    const bot = await botForCategory(common ? (settings.reportBotId ?? null) : row.bot_id)
    const target = common ?? own
    await botSend(bot.token, target, await buildCategoryReport(row.category_id, row.period, tz, window), [], { html: true })
    if (row.agent_enabled) await botSend(bot.token, target, await buildAgentReport(row.category_id, tz))
  }

  const viewsBot = await botForCategory(row.bot_id)
  const parts = await ncViewsReportParts(settings, row.category_id, row.period)
  const sentIds: number[] = []
  for (const part of parts) {
    sentIds.push((await botSend(viewsBot.token, own, part, [], { html: true })).message_id)
  }
  // Answers to a command are not pinned: only the scheduled or manual report of the category's own group is.
  if (!opts.here && sentIds.length) await pinReport(viewsBot.token, own, row.category_id, sentIds[0])
}

/** Replaces the previous pinned report with the new one. A group where the bot cannot pin still gets the report. */
async function pinReport(token: string, target: { chatId: string; topicId: number | null }, categoryId: ID, messageId: number) {
  try {
    const prev = await q1<{ pinned_message_id: string | null }>('select pinned_message_id::text from category_reports where category_id = $1', [categoryId])
    if (prev?.pinned_message_id) await botUnpin(token, target, Number(prev.pinned_message_id)).catch(() => {})
    await botPin(token, target, messageId)
    await q('update category_reports set pinned_message_id = $2 where category_id = $1', [categoryId, messageId])
  } catch (err) {
    await logEvent({ level: 'warning', type: 'delivery_error', categoryId, summary: `Отчёт отправлен, но не закреплён: ${errorText(err)}. Дайте боту право закреплять сообщения` }).catch(() => {})
  }
}

/**
 * Posts one successful invite to the category's report group. Never throws: a failed notification must not turn a
 * completed invite into a retry, it is only logged.
 */
export async function notifyInvite(taskId: ID) {
  try {
    const r = await q1<{
      category_id: ID; category: string; bot_id: ID | null; chat_id: string; topic_id: number | null
      target: string; mode: string; error: string | null; source: string | null
      account: string | null; account_username: string | null; account_phone: string | null; account_telegram_id: string | null
      author_name: string | null; author_username: string | null; author_telegram_id: string | null
      source_chat: string | null; target_title: string | null
      today: number
    }>(
      `select t.category_id, c.name as category, r.bot_id, r.chat_id, r.topic_id, t.target, t.mode, t.error, t.source,
              a.display_name as account, a.username as account_username, a.phone_masked as account_phone, a.telegram_id::text as account_telegram_id,
              m.author_name, m.author_username, m.author_telegram_id::text, ch.title as source_chat,
              (select tc.title from telegram_chats tc
                where tc.username is not null and lower(tc.username) = lower(substring(t.target from '(?:t\\.me/|@)([A-Za-z0-9_]+)\\s*$'))
                limit 1) as target_title,
              (select count(*)::int from invite_tasks x where x.account_id = t.account_id and x.status = 'done' and x.done_at > now() - interval '24 hours') as today
       from invite_tasks t
       join categories c on c.id = t.category_id
       join category_reports r on r.category_id = t.category_id and r.enabled and r.invite_notify and r.chat_id <> ''
       left join telegram_accounts a on a.id = t.account_id
       left join applications ap on ap.id = t.application_id
       left join incoming_messages m on m.id = coalesce(t.message_id, ap.message_id)
       left join telegram_chats ch on ch.id = m.chat_id
       where t.id = $1 and t.status = 'done'`,
      [taskId],
    )
    if (!r) return
    const h = escapeHtml
    const added = r.mode === 'add' && !r.error
    const user = (username: string | null, telegramId: string | null, name: string | null, extra?: string | null) => {
      const label = username ? `@${username}` : name?.trim() || 'без имени'
      const link = username ? `https://t.me/${username}` : telegramId ? `tg://user?id=${telegramId}` : null
      const main = link ? `<a href="${h(link)}">${h(label)}</a>` : h(label)
      const tail = [username && name?.trim() ? name.trim() : null, extra].filter(Boolean).join(', ')
      return tail ? `${main} (${h(tail)})` : main
    }
    const group = r.target_title ? `<a href="${h(r.target)}">${h(r.target_title)}</a>` : h(r.target)
    const text = [
      `<b>Инвайт в ${group}</b>`,
      '',
      `Кто пригласил: ${user(r.account_username, r.account_telegram_id, r.account, r.account_username ? null : r.account_phone)}`,
      `Кого пригласили: ${user(r.author_username, r.author_telegram_id, r.author_name)}`,
      `Как: ${
        added
          ? 'добавлен в группу (Telegram подтвердил участие)'
          : r.mode !== 'add'
            ? 'отправлена ссылка в личку'
            : r.error?.includes('не появился')
              ? 'Telegram не добавил человека, хотя ответил «ок» — скрытое ограничение на приглашения от этого аккаунта. Отправлена ссылка в личку'
              : 'отправлена ссылка в личку (добавить нельзя — у человека закрыты приглашения)'
      }`,
      ...(r.source_chat
        ? [`Где нашли: ${r.source === 'chat' ? 'писал' : 'оставил заявку'} в «${h(r.source_chat)}»`]
        : []),
      '',
      `<i>Этот аккаунт за сутки: ${r.today} · ${h(r.category)}</i>`,
    ].join('\n')
    const bot = await botForCategory(r.bot_id)
    await botSend(bot.token, { chatId: r.chat_id.trim(), topicId: r.topic_id }, text, [], { html: true })
  } catch (err) {
    await logEvent({ level: 'warning', type: 'delivery_error', summary: `Уведомление об инвайте не отправлено: ${errorText(err)}` }).catch(() => {})
  }
}

/** Claims every report that is due in the workspace timezone, then sends each; a failed send is not retried until the next period. */
export async function runCategoryReports(s: AppSettings) {
  const tz = s.timezone || 'Europe/Moscow'
  // The period is marked as sent only after delivery, so a database or Telegram outage at report time means a retry
  // REPORT_RETRY_MINUTES later instead of a lost report; attempt_at keeps two workers from sending it twice.
  const due = await q<ReportRow & { sent_key: string }>(
    `with t as (
       select to_char(now() at time zone $1, 'YYYY-MM-DD') as d, to_char(now() at time zone $1, 'IYYY-"W"IW') as w,
              to_char(now() at time zone $1, 'YYYY-MM') as m,
              extract(hour from now() at time zone $1)::int as h, extract(isodow from now() at time zone $1)::int as dow
     )
     update category_reports r
        set attempt_at = now()
       from t
      where r.enabled and r.chat_id <> '' and t.h >= r.hour
        and (r.period <> 'weekly' or t.dow >= r.weekday)
        and r.last_sent_key <> case r.period when 'daily' then t.d when 'weekly' then t.w else t.m end
        and (r.attempt_at is null or r.attempt_at < now() - make_interval(mins => $2))
      returning r.category_id, r.bot_id, r.chat_id, r.topic_id, r.period, r.agent_enabled,
                case r.period when 'daily' then t.d when 'weekly' then t.w else t.m end as sent_key`,
    [tz, REPORT_RETRY_MINUTES],
  )
  const commonChat = s.summaryChatId?.trim()
  for (const { sent_key, ...row } of due) {
    try {
      // With the common category reports on, that job already posts the by-role report there for every other group.
      const skipRole = Boolean(s.summaryCategoryReports && commonChat && row.chat_id.trim() !== commonChat)
      await sendCategoryReport(row, tz, undefined, { skipRole })
    } catch (err) {
      const message = errorText(err)
      console.error(`[reports] отчёт категории ${row.category_id} не отправлен, повтор через ${REPORT_RETRY_MINUTES} мин: ${message}`)
      await q('update category_reports set last_error = $2 where category_id = $1', [row.category_id, message.slice(0, 500)]).catch(() => {})
      await logEvent({ level: 'warning', type: 'delivery_error', categoryId: row.category_id, summary: `Отчёт категории не отправлен, повторю через ${REPORT_RETRY_MINUTES} мин: ${message}` }).catch(() => {})
      continue
    }
    await markReportSent(row.category_id, sent_key)
  }
}

const REPORT_RETRY_MINUTES = 10

/** A blip right after delivery must not leave the period unmarked, or the report would go out again. */
async function markReportSent(categoryId: ID, key: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await q('update category_reports set last_sent_key = $2, last_sent_at = now(), last_error = null, attempt_at = null where category_id = $1', [categoryId, key])
      return
    } catch (err) {
      if (attempt >= 5) {
        console.error(`[reports] отчёт категории ${categoryId} отправлен, но не отмечен: ${errorText(err)}`)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 3_000))
    }
  }
}

/** Sends the report right now to every category that has its own report group; returns how many went out. */
export async function runCategoryReportsNow(s: AppSettings, window: ReportWindow) {
  const tz = s.timezone || 'Europe/Moscow'
  const rows = await q<ReportRow>(
    `select r.category_id, r.bot_id, r.chat_id, r.topic_id, r.period, r.agent_enabled
       from category_reports r join categories c on c.id = r.category_id
      where r.enabled and r.chat_id <> '' and c.status = 'active'`,
  )
  let sent = 0
  const commonChat = s.summaryChatId?.trim()
  for (const row of rows) {
    try {
      // The manual run posts the common by-role reports right after this, for every group except the common one.
      await sendCategoryReport(row, tz, window, { skipRole: Boolean(commonChat && row.chat_id.trim() !== commonChat) })
      sent += 1
    } catch (err) {
      await logEvent({ level: 'warning', type: 'delivery_error', categoryId: row.category_id, summary: `Отчёт категории не отправлен: ${errorText(err)}` }).catch(() => {})
    }
  }
  return sent
}

/** Roles that send messages from the account; only these are hurt by a spam block. */
const WRITE_ROLES = ['spammer', 'inviter', 'sender', 'assigned']
const writesInCategory = (a: CategoryAccount) => WRITE_ROLES.some((r) => a.roles.includes(r))

function alertEffect(a: CategoryAccount, state: AccountState) {
  if (state === 'spam') {
    const stopped = [
      a.roles.includes('spammer') && 'комментарии',
      a.roles.includes('inviter') && 'инвайты',
      a.roles.includes('sender') && 'отправка сообщений',
    ].filter(Boolean)
    return `${stopped.length ? `С этого аккаунта на паузе: ${stopped.join(', ')}.` : 'Писать с этого аккаунта сейчас нельзя.'} Остальные аккаунты категории работают как обычно.`
  }
  if (state === 'banned') return 'Аккаунт не работает совсем. Его нужно заменить новым.'
  if (state === 'auth') return 'Аккаунт остановлен. Войдите в него заново в разделе «Аккаунты», после этого он вернётся в работу.'
  return 'Аккаунт остановлен из-за ошибки и сам не вернётся в работу.'
}

function alertText(category: string, a: CategoryAccount, state: AccountState, what: string) {
  const h = escapeHtml
  const headline = state === 'spam' ? 'Спамблок у аккаунта' : state === 'banned' ? 'Аккаунт забанен' : state === 'auth' ? 'Аккаунту нужен повторный вход' : 'Ошибка аккаунта'
  return [
    `🚨 <b>${headline}</b> · ${h(category)}`,
    `Аккаунт: <b>${accountLink(a)}</b>`,
    `Роль в категории: ${h(rolesText(a) || 'без роли')}`,
    `Что случилось: ${h(what)}`,
    `<i>${h(alertEffect(a, state))}</i>`,
  ].join('\n')
}

function recoveryText(category: string, a: CategoryAccount) {
  const h = escapeHtml
  return [`✅ <b>Аккаунт снова работает</b> · ${h(category)}`, `Аккаунт: <b>${accountLink(a)}</b>`, `Роль в категории: ${h(rolesText(a) || 'без роли')}`].join('\n')
}

/**
 * Posts to the category's report group the moment one of its accounts gets a spam block, a ban or a lost session,
 * and once more when it recovers. The last known state per account lives in alert_state and is only advanced after
 * a successful send, so an unreachable group gets the alert on a later cycle.
 */
export async function runCategoryAlerts(s: AppSettings) {
  const tz = s.timezone || 'Europe/Moscow'
  const reports = await q<{ category_id: ID; bot_id: ID | null; chat_id: string; topic_id: number | null; name: string }>(
    `select r.category_id, r.bot_id, r.chat_id, r.topic_id, c.name from category_reports r join categories c on c.id = r.category_id
     where r.enabled and r.alerts_enabled and r.chat_id <> ''`,
  )
  for (const r of reports) {
    try {
      const accounts = await categoryAccounts(r.category_id)
      const prefix = `cat:${r.category_id}:acc:`
      const prev = new Map(
        (await q<{ key: string; message: string }>(`select key, message from alert_state where key like $1`, [`${prefix}%`])).map((x) => [x.key, x.message]),
      )
      let bot: Awaited<ReturnType<typeof botForCategory>> | null = null
      for (const a of accounts) {
        const cur = accountState(a, tz)
        // Спамблок запрещает только писать. Аккаунту, который в категории лишь читает чаты (парсер), он не мешает.
        const harmless = cur.state === 'spam' && !writesInCategory(a)
        const state = cur.state === 'paused' || harmless ? 'ok' : cur.state
        const key = prefix + a.id
        const before = prev.get(key) ?? 'ok'
        if (state === before) continue
        if (state === 'ok' && harmless) {
          await q(
            `insert into alert_state (key, active, message, sent_at) values ($1, false, 'ok', now())
             on conflict (key) do update set active = false, message = 'ok', sent_at = now()`,
            [key],
          )
          continue
        }
        bot ??= await botForCategory(r.bot_id)
        const text = state === 'ok' ? recoveryText(r.name, a) : alertText(r.name, a, state, cur.text)
        await botSend(bot.token, { chatId: r.chat_id.trim(), topicId: r.topic_id }, text, [], { html: true })
        await q(
          `insert into alert_state (key, active, message, sent_at) values ($1, $2, $3, now())
           on conflict (key) do update set active = excluded.active, message = excluded.message, sent_at = now()`,
          [key, state !== 'ok', state],
        )
      }
    } catch (err) {
      console.error('[category-alerts]', r.name, errorText(err))
    }
  }
}

interface RosterEntry {
  name: string
  roles: string
  url: string | null
}

function parseRoster(message: string): RosterEntry | null {
  try {
    const v = JSON.parse(message) as Partial<RosterEntry>
    return typeof v.name === 'string' && typeof v.roles === 'string' ? { name: v.name, roles: v.roles, url: v.url ?? null } : null
  } catch {
    return null
  }
}

const MAX_ROSTER_LINES = 20

function rosterSection(title: string, items: string[]) {
  if (!items.length) return []
  const shown = items.slice(0, MAX_ROSTER_LINES)
  return ['', `<b>${title}</b> · ${items.length}`, ...shown, ...(items.length > shown.length ? [`<i>…и ещё ${items.length - shown.length}</i>`] : [])]
}

/**
 * Tells the category's report group when an account joins or leaves the category or changes role, however that happened:
 * category settings, the account's work category, the invite list or the chats it parses. The roster that reports and
 * alerts count is the same one compared here, so the notice and the next report always agree.
 * The last seen roster lives in alert_state and is only advanced after a successful send; the first pass for a category
 * records it silently, so turning this on does not flood the group with the whole existing roster.
 */
export async function runCategoryRoster() {
  const reports = await q<{ category_id: ID; bot_id: ID | null; chat_id: string; topic_id: number | null; name: string }>(
    `select r.category_id, r.bot_id, r.chat_id, r.topic_id, c.name from category_reports r join categories c on c.id = r.category_id
     where r.enabled and r.alerts_enabled and r.chat_id <> ''`,
  )
  for (const r of reports) {
    try {
      const prefix = `cat:${r.category_id}:member:`
      const seedKey = `cat:${r.category_id}:roster`
      const [accounts, prevRows, seeded] = await Promise.all([
        categoryAccounts(r.category_id),
        q<{ key: string; message: string }>(`select key, message from alert_state where key like $1`, [`${prefix}%`]),
        q1<{ key: string }>(`select key from alert_state where key = $1`, [seedKey]),
      ])
      const prev = new Map(prevRows.map((x) => [x.key, parseRoster(x.message)]))
      const current = new Map(accounts.map((a) => [prefix + a.id, { name: a.name, roles: rolesKey(a.roles), url: accountUrl(a) } satisfies RosterEntry]))

      const upserts = [...current].filter(([key, cur]) => {
        const before = prev.get(key)
        return !before || before.roles !== cur.roles || before.name !== cur.name || before.url !== cur.url
      })
      const removed = [...prev].filter(([key]) => !current.has(key))

      if (seeded) {
        const h = escapeHtml
        const added = upserts.filter(([key]) => !prev.has(key)).map(([, c]) => `➕ ${nameLink(c.name, c.url)} — ${h(rolesLabel(c.roles))}`)
        const changed = upserts
          .filter(([key, c]) => prev.get(key) && prev.get(key)!.roles !== c.roles)
          .map(([key, c]) => `🔁 ${nameLink(c.name, c.url)}: ${h(rolesLabel(prev.get(key)!.roles))} → <b>${h(rolesLabel(c.roles))}</b>`)
        const gone = removed.map(([, b]) => `➖ ${nameLink(b?.name ?? 'аккаунт', b?.url ?? null)}${b ? ` — был ${h(rolesLabel(b.roles))}` : ''}`)
        if (added.length || changed.length || gone.length) {
          const text = [
            `👥 <b>Состав аккаунтов изменился</b> · ${h(r.name)}`,
            ...rosterSection('Назначены на категорию', added),
            ...rosterSection('Сменили роль', changed),
            ...rosterSection('Сняты с категории', gone),
            '',
            `<i>Сейчас на категории: ${current.size}. Отчёты и тревоги считают уже по новому составу${gone.length ? ', снятые больше не учитываются' : ''}.</i>`,
          ].join('\n')
          const bot = await botForCategory(r.bot_id)
          await botSend(bot.token, { chatId: r.chat_id.trim(), topicId: r.topic_id }, text, [], { html: true })
        }
      }

      if (upserts.length || !seeded) {
        await q(
          `insert into alert_state (key, active, message, sent_at)
           select k, true, m, now() from unnest($1::text[], $2::text[]) as t(k, m)
           on conflict (key) do update set message = excluded.message, sent_at = now()`,
          [[...upserts.map(([k]) => k), seedKey], [...upserts.map(([, c]) => JSON.stringify(c)), '']],
        )
      }
      if (removed.length) await q(`delete from alert_state where key = any($1::text[])`, [removed.map(([k]) => k)])
    } catch (err) {
      console.error('[category-roster]', r.name, errorText(err))
    }
  }
}
