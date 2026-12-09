import { q, q1 } from '../server/db'
import type { AppSettings } from '../types'
import { formatMoney, localDayStart, snapshotBalance, usageSince } from './ai-usage'
import { botSend, escapeHtml, splitLines, stripHtml, type BotTarget } from './bot'
import { botForCategory } from './bots'
import { BAN_RE, buildCategoryReport, idleAccounts, runCategoryAlerts, runCategoryReports, runCategoryReportsNow, runCategoryRoster, type ReportWindow } from './category-reports'
import { DEFAULT_LOSS_THRESHOLD, DEFAULT_NO_APPLICATIONS_HOURS, getChatLossReport, getSilentCategories, hoursText, pruneChatLosses } from './chat-health'
import { errorText, logEvent } from './events'
import { accountLabel, buildNcReport, runNcDailyReport } from './nc-monitor'
import { READING_ROLES_SQL } from './tg-chats'
import type { ClientProvider } from './tg-client'
import { explainError, humanizeError } from '../error-explain'
import { pluralize } from '../format'

type Stream = 'alerts' | 'summary'

/** Alerts go to the alerts group; with only one common group set, they share the summary group. */
function targetOf(s: AppSettings, stream: Stream): BotTarget | null {
  const alertsChat = s.alertsChatId?.trim()
  if (stream === 'alerts' && alertsChat) return { chatId: alertsChat, topicId: s.alertsTopicId ?? null }
  const chatId = s.summaryChatId?.trim()
  if (!chatId) return null
  return { chatId, topicId: s.summaryTopicId ?? null }
}

async function post(s: AppSettings, stream: Stream, text: string, html = false) {
  const target = targetOf(s, stream)
  if (!target) return false
  const bot = await botForCategory(s.reportBotId ?? null)
  for (const part of splitLines(text)) await botSend(bot.token, target, part, [], { html })
  return true
}

/**
 * Sends an alert when its condition appears and a short "resolved" note when it clears.
 * State is only updated after a successful send, so a temporarily unreachable chat gets the alert later.
 */
const h = escapeHtml

/** Title is a short bold headline; lines follow it. Both are HTML, so callers escape dynamic values with h(). */
interface AlertText {
  title: string
  lines: string[]
}

const alertHtml = (icon: string, a: AlertText) => [`${icon} <b>${a.title}</b>`, ...a.lines].join('\n')

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

async function syncAlert(s: AppSettings, key: string, active: boolean, alert: AlertText, resolved: AlertText) {
  const prev = await q1<{ active: boolean; message: string }>('select active, message from alert_state where key = $1', [key])
  if (active && prev?.active) return
  if (!active && !prev?.active) return
  const sent = await post(s, 'alerts', active ? alertHtml('🚨', alert) : alertHtml('✅', resolved), true)
  if (!sent) return
  const summary = stripHtml([alert.title, ...alert.lines].join(' · '))
  await q(
    `insert into alert_state (key, active, message, sent_at) values ($1, $2, $3, now())
     on conflict (key) do update set active = excluded.active, message = excluded.message, sent_at = now()`,
    [key, active, summary],
  )
  if (active) await logEvent({ level: 'warning', type: 'alert_sent', summary: `Тревога в Telegram: ${summary}`.slice(0, 500) })
}

async function spamBlockAlerts(s: AppSettings) {
  const tz = s.timezone || 'Europe/Moscow'
  const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  const rows = await q<{
    id: string
    display_name: string
    username: string | null
    category: string | null
    spam_status: string | null
    limited_until: Date | null
    checked_at: Date | null
  }>(
    `select a.id, a.display_name, a.username, cat.name as category, sc.status as spam_status, sc.limited_until, sc.checked_at
     from telegram_accounts a
     left join categories cat on cat.id = a.work_category_id
     left join lateral (select x.status, x.limited_until, x.checked_at from account_spam_checks x where x.account_id = a.id order by x.checked_at desc limit 1) sc on true
     where a.status = 'active'`,
  )
  for (const a of rows) {
    const until = a.limited_until ? new Date(a.limited_until) : null
    const limited = a.spam_status === 'limited' && (!until || until.getTime() > Date.now())
    const where = a.category ? ` · категория «${h(a.category)}»` : ''
    await syncAlert(
      s,
      `spam:${a.id}`,
      limited,
      {
        title: `Спамблок · ${h(a.display_name)}${a.username ? ` (@${h(a.username)})` : ''}`,
        lines: [
          `🟠 Аккаунт: ${accountLabel(a.display_name, a.username)}${where}`,
          until
            ? `⏳ Ограничение до: <b>${fmt.format(until)}</b>`
            : '⏳ Ограничение до: <b>срок не указан</b> — Telegram дату не назвал, действует, пока не снимут',
          ...(a.checked_at ? [`🔎 Обнаружено: ${fmt.format(new Date(a.checked_at))}`] : []),
          '<i>Аккаунт не пишет людям без общего контакта и не добавляет в группы. Снять ограничение можно апелляцией в @SpamBot.</i>',
        ],
      },
      {
        title: `Спамблок снят · ${h(a.display_name)}${a.username ? ` (@${h(a.username)})` : ''}`,
        lines: [`🟢 Аккаунт: ${accountLabel(a.display_name, a.username)}${where}`, 'Снова может писать и приглашать'],
      },
    )
  }
}

async function accountAlerts(s: AppSettings) {
  const rows = await q<{ id: string; display_name: string; username: string | null; status: string; last_error: string | null; category: string | null }>(
    `select a.id, a.display_name, a.username, a.status, a.last_error, cat.name as category
     from telegram_accounts a left join categories cat on cat.id = a.work_category_id where a.status <> 'paused'`,
  )
  for (const a of rows) {
    const broken = a.status === 'auth_required' || a.status === 'error'
    const banned = BAN_RE.test(a.last_error ?? '')
    const what = banned ? 'Бан или отозванная сессия' : a.status === 'auth_required' ? 'Слетела сессия' : 'Аккаунт вылетел с ошибкой'
    const hint = banned ? 'Похоже, аккаунт заблокирован или сессию отозвали.' : a.status === 'auth_required' ? 'Нужен повторный вход.' : ''
    const where = a.category ? ` · категория «${h(a.category)}»` : ''
    await syncAlert(
      s,
      `account:${a.id}`,
      broken,
      {
        title: `${what} · ${h(a.display_name)}${a.username ? ` (@${h(a.username)})` : ''}`,
        lines: [
          `🔴 Аккаунт: ${accountLabel(a.display_name, a.username)}${where}`,
          ...(hint ? [hint] : []),
          ...(a.last_error ? [`<i>${h(a.last_error.slice(0, 300))}</i>`] : []),
        ],
      },
      {
        title: `Аккаунт снова работает · ${h(a.display_name)}${a.username ? ` (@${h(a.username)})` : ''}`,
        lines: [`🟢 Аккаунт: ${accountLabel(a.display_name, a.username)}${where}`],
      },
    )
  }
}

async function botAlerts(s: AppSettings) {
  const rows = await q<{ key: string; title: string; gone: boolean }>(
    `select m.bot_id || ':' || m.chat_id as key, coalesce(c.title, m.chat_id) as title, m.bot_status in ('left', 'kicked') as gone
     from bot_chat_members m left join bot_chats c on c.chat_id = m.chat_id
     where exists (select 1 from categories cat where m.chat_id in (cat.bot_chat_id, cat.bot_keywords_chat, cat.bot_applications_chat, cat.bot_replies_chat))`,
  )
  for (const r of rows) {
    await syncAlert(
      s,
      `bot:${r.key}`,
      r.gone,
      { title: `Бота удалили из группы · «${h(r.title)}»`, lines: ['🤖 Заявки в эту группу сейчас не приходят', '<i>Добавьте бота обратно и сделайте администратором.</i>'] },
      { title: `Бот снова в группе · «${h(r.title)}»`, lines: ['Заявки снова будут приходить'] },
    )
  }
}

async function silenceAlert(s: AppSettings) {
  const hours = s.alertSilenceHours ?? 0
  if (hours <= 0) return
  const row = await q1<{ last: Date | null; chats: number }>(
    `select (select max(received_at) from incoming_messages) as last, (select count(*)::int from telegram_chats where status = 'active') as chats`,
  )
  if (!row?.chats) return
  const silent = !row.last || Date.now() - row.last.getTime() > hours * 3_600_000
  await syncAlert(
    s,
    'silence',
    silent,
    {
      title: 'Сообщения не приходят',
      lines: [`📭 Тишина больше ${hours} ч`, '<i>Проверьте аккаунты-парсеры: возможно, слетели сессии или аккаунты вышли из чатов.</i>'],
    },
    { title: 'Сообщения снова приходят', lines: [] },
  )
}

/** One alert per category: it fires once when applications stop and clears when the next one arrives. */
async function noApplicationsAlert(s: AppSettings) {
  const hours = s.alertNoApplicationsHours ?? DEFAULT_NO_APPLICATIONS_HOURS
  if (hours <= 0) return
  for (const c of await getSilentCategories(hours)) {
    await syncAlert(
      s,
      `no_apps:${c.id}`,
      c.silent,
      {
        title: `Нет заявок · «${h(c.name)}»`,
        lines: [`⏱ Без новых заявок: <b>${h(hoursText(c.hours))}</b>`, `🔎 ${h(capitalize(c.reason))}`],
      },
      { title: `Заявки снова идут · «${h(c.name)}»`, lines: [] },
    )
  }
}

async function chatLossAlert(s: AppSettings) {
  const threshold = s.alertLostChatsPerDay ?? DEFAULT_LOSS_THRESHOLD
  if (threshold <= 0) return
  await pruneChatLosses()
  const r = await getChatLossReport(s.timezone || 'Europe/Moscow', threshold)
  const worst = r.accounts.filter((a) => a.lost24 > 0).slice(0, 3).map((a) => `${h(a.name)} — ${a.lost24}`)
  const titles = r.recent.slice(0, 5).map((c) => `«${h(c.title)}»`)
  await syncAlert(
    s,
    'chat_loss',
    r.spike !== null,
    {
      title: 'Аккаунты теряют чаты',
      lines: [
        ...(r.spike ? [`🚪 ${h(r.spike)}`] : []),
        ...(worst.length ? [`Больше всего у: ${worst.join(', ')}`] : []),
        ...(titles.length ? [`Последние: ${titles.join(', ')}`] : []),
      ],
    },
    { title: 'Потери чатов в норме', lines: [`За сутки: ${r.lost24}`] },
  )
}

async function balanceAlert(s: AppSettings) {
  const snap = await snapshotBalance()
  const threshold = s.alertBalanceBelow ?? 0
  if (!snap || threshold <= 0 || !s.notifyOnAiError) return
  const low = snap.balance < threshold
  await syncAlert(
    s,
    'balance',
    low,
    {
      title: 'Заканчивается баланс AI',
      lines: [`💳 Осталось: <b>${h(formatMoney(snap.balance, snap.currency))}</b>`, `Порог тревоги: ${h(formatMoney(threshold, snap.currency))}`],
    },
    { title: 'Баланс AI пополнен', lines: [`Сейчас: <b>${h(formatMoney(snap.balance, snap.currency))}</b>`] },
  )
}

async function aiErrorAlert(s: AppSettings) {
  if (!s.notifyOnAiError) return
  const [row, byCategory] = await Promise.all([
    q1<{ n: number; retries: number; raw: string | null }>(
      `select count(*) filter (where level = 'error')::int as n, count(*) filter (where level = 'warning')::int as retries,
              (array_agg(coalesce(details->>'raw', summary) order by at desc) filter (where level = 'error'))[1] as raw
       from system_events where type = 'ai_provider_error' and at > now() - interval '30 minutes'`,
    ),
    q<{ name: string; n: number }>(
      `select coalesce(c.name, 'без категории') as name, count(*)::int as n from system_events e left join categories c on c.id = e.category_id
       where e.type = 'ai_provider_error' and e.level = 'error' and e.at > now() - interval '30 minutes' group by 1 order by n desc limit 4`,
    ),
  ])
  const n = row?.n ?? 0
  const ex = explainError(`AI ${row?.raw ?? ''}`)
  await syncAlert(
    s,
    'ai_errors',
    n > 0,
    {
      title: ex ? h(ex.title) : 'AI не смог проверить сообщения',
      lines: [
        `За последние 30 минут AI не смог проверить <b>${pluralize(n, ['сообщение', 'сообщения', 'сообщений'])}</b> даже после повторов${row?.retries ? ` (ещё ${pluralize(row.retries, ['раз', 'раза', 'раз'])} помог повтор)` : ''}. Заявки из них могли потеряться.`,
        ...(byCategory.length ? [`Где: ${byCategory.map((c) => `«${h(c.name)}» — ${c.n}`).join(', ')}`] : []),
        `Почему: ${h(ex?.why ?? humanizeError(row?.raw ?? '').slice(0, 250))}`,
        ...(ex?.action ? [`Что делать: ${h(ex.action)}`] : []),
      ],
    },
    { title: 'AI снова проверяет сообщения', lines: ['Ошибок за последние 30 минут нет.'] },
  )
}

function localParts(tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('ru-RU', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  )
  return { date: `${parts.day}.${parts.month}.${parts.year}`, hour: Number(parts.hour) }
}

/** Who feeds parsing and who only sits in chats for its own role; mirrors readingChatClause. */
export async function roleOverlap() {
  const [totals, others] = await Promise.all([
    q1<{ readers: number; read_chats: number; duplicates: number }>(
      `with r as (
         select c.telegram_id, c.account_id from telegram_chats c join telegram_accounts a on a.id = c.account_id
         where c.status in ('active', 'pending') and a.role in ${READING_ROLES_SQL} and a.status = 'active' and a.session_encrypted is not null)
       select count(distinct account_id)::int as readers, count(distinct telegram_id)::int as read_chats,
              (select count(*)::int from (select telegram_id from r group by telegram_id having count(*) > 1) d) as duplicates
       from r`,
    ),
    q<{ name: string; chats: number }>(
      `select a.display_name || coalesce(' (@' || a.username || ')', '') as name, count(c.id)::int as chats
       from telegram_accounts a join telegram_chats c on c.account_id = a.id and c.status in ('active', 'pending')
       where a.role not in ${READING_ROLES_SQL} and a.status = 'active'
       group by a.id, a.display_name, a.username order by chats desc`,
    ),
  ])
  return { readers: totals?.readers ?? 0, readChats: totals?.read_chats ?? 0, duplicates: totals?.duplicates ?? 0, others }
}

export async function buildSummary(s: AppSettings, window?: { since: Date; title: string }) {
  const tz = s.timezone || 'Europe/Moscow'
  const since = window?.since ?? (await localDayStart(tz))
  const [funnel, top, fixes, usage, snap, lost, byCategory, replies, invites, kicked, troubled, limited, roles, idle] = await Promise.all([
    q1<{ received: number; passed: number; applications: number; rejected: number }>(
      `select count(*)::int as received, count(*) filter (where r.filter_passed)::int as passed,
              count(*) filter (where r.outcome = 'application')::int as applications,
              count(*) filter (where r.outcome = 'ai1_rejected')::int as rejected
       from incoming_messages m join processing_results r on r.message_id = m.id where m.received_at >= $1`,
      [since],
    ),
    q<{ title: string; n: number }>(
      `select c.title, count(*)::int as n from applications ap join telegram_chats c on c.id = ap.chat_id
       where ap.created_at >= $1 and ap.status <> 'dismissed' group by c.title order by n desc limit 5`,
      [since],
    ),
    q1<{ n: number }>(`select count(*)::int as n from ai_feedback where updated_at >= $1 and ai_relevant is distinct from human_relevant`, [since]),
    usageSince(since),
    snapshotBalance(),
    q1<{ n: number }>(`select count(*)::int as n from chat_losses where lost_at >= $1`, [since]),
    q<{ name: string; n: number }>(
      `select c.name, count(*)::int as n from applications ap join categories c on c.id = ap.category_id
       where ap.created_at >= $1 and ap.status <> 'dismissed' group by c.name order by n desc`,
      [since],
    ),
    q1<{ sent: number; failed: number; dm: number; chat: number }>(
      `select count(*) filter (where status = 'sent')::int as sent, count(*) filter (where status = 'failed')::int as failed,
              count(*) filter (where status = 'sent' and kind = 'dialog_reply')::int as dm,
              count(*) filter (where status = 'sent' and kind = 'reply')::int as chat
       from outgoing_messages where kind in ('reply', 'dialog_reply', 'spam_redirect') and coalesce(sent_at, created_at) >= $1`,
      [since],
    ),
    q1<{ done: number; skipped: number; failed: number; pending: number }>(
      `select count(*) filter (where status = 'done' and done_at >= $1)::int as done,
              count(*) filter (where status = 'skipped' and done_at >= $1)::int as skipped,
              count(*) filter (where status = 'failed' and done_at >= $1)::int as failed,
              count(*) filter (where status = 'pending')::int as pending
       from invite_tasks`,
      [since],
    ),
    q<{ name: string; n: number }>(
      `select a.display_name || coalesce(' (@' || a.username || ')', '') as name, count(*)::int as n from catalog_assignments ca join telegram_accounts a on a.id = ca.account_id
       where ca.state = 'kicked' and ca.left_at >= $1 group by a.id, a.display_name, a.username order by n desc`,
      [since],
    ),
    q<{ name: string; status: string; error: string | null }>(
      `select display_name || coalesce(' (@' || username || ')', '') as name, status, last_error as error from telegram_accounts where status in ('auth_required', 'error') order by display_name`,
    ),
    q<{ name: string }>(
      `select distinct a.display_name || coalesce(' (@' || a.username || ')', '') as name from account_spam_checks s join telegram_accounts a on a.id = s.account_id
       where s.status = 'limited' and s.checked_at >= $1`,
      [since],
    ),
    roleOverlap(),
    idleAccounts().catch(() => []),
  ])
  const f = funnel ?? { received: 0, passed: 0, applications: 0, rejected: 0 }
  const cur = snap?.currency ?? ''
  const r = replies ?? { sent: 0, failed: 0, dm: 0, chat: 0 }
  const inv = invites ?? { done: 0, skipped: 0, failed: 0, pending: 0 }
  const kickedTotal = kicked.reduce((sum, k) => sum + k.n, 0)
  const names = (list: string[]) => (list.length > 5 ? `${list.slice(0, 5).map(h).join(', ')} и ещё ${list.length - 5}` : list.map(h).join(', '))
  const banned = troubled.filter((a) => BAN_RE.test(a.error ?? ''))
  const reloginNeeded = troubled.filter((a) => !banned.includes(a))
  const problems = [
    ...(banned.length ? [`⛔ Бан или отозванная сессия: ${names(banned.map((a) => a.name))}`] : []),
    ...(limited.length ? [`🟠 Спамблок: ${names(limited.map((a) => a.name))}`] : []),
    ...(reloginNeeded.length ? [`🔑 Нужен повторный вход: ${names(reloginNeeded.map((a) => a.name))}`] : []),
  ]
  const inviteTotal = inv.done + inv.skipped + inv.failed + inv.pending
  const lines = [
    `📊 <b>${h(window?.title ?? `Вечерняя сводка за ${localParts(tz).date}`)}</b>`,
    `<i>${h(s.workspaceName)}</i>`,
    '',
    `🎯 <b>Заявки: ${f.applications}</b>`,
    ...byCategory.map((c) => `• ${h(c.name)} — <b>${c.n}</b>`),
    '',
    '🔎 <b>Отбор сообщений</b>',
    `Пришло: <b>${f.received}</b>`,
    `Прошли фильтр: <b>${f.passed}</b>`,
    `Отказов AI: <b>${f.rejected}</b>`,
    ...(fixes?.n ? [`Исправлено вручную: ${fixes.n}`] : []),
    '',
    '💬 <b>Ответы и инвайты</b>',
    `Ответов отправлено: <b>${r.sent}</b>${r.sent ? ` (в чатах ${r.chat}, в ЛС ${r.dm})` : ''}${r.failed ? ` · не ушло: ${r.failed}` : ''}`,
    ...(inviteTotal
      ? [`Приглашено: <b>${inv.done}</b>${inv.skipped ? ` · пропущено ${inv.skipped}` : ''}${inv.failed ? ` · ошибок ${inv.failed}` : ''} · в очереди ${inv.pending}`]
      : []),
    '',
    '🚪 <b>Потери чатов</b>',
    kickedTotal ? `Исключили из чатов: <b>${kickedTotal}</b> — ${names(kicked.map((k) => `${k.name} (${k.n})`))}` : 'Исключений нет',
    ...(lost?.n ? [`Потеряно чатов за период: ${lost.n}`] : []),
    '',
    '🛡 <b>Аккаунты</b>',
    ...(problems.length ? problems : ['Всё в порядке: банов и ограничений нет']),
    ...(idle.length ? [`😴 Без назначения (не в категориях и не в проектах): ${idle.length}`] : []),
    '',
    '👥 <b>Роли и чаты</b>',
    `Парсят: <b>${pluralize(roles.readers, ['аккаунт', 'аккаунта', 'аккаунтов'])}</b> · уникальных чатов <b>${roles.readChats}</b>`,
    ...(roles.duplicates ? [`Один чат у нескольких парсеров: ${roles.duplicates} — читает только один, дублей заявок нет`] : []),
    ...(roles.others.length
      ? [`Не парсят (работают по своей роли): ${names(roles.others.map((o) => `${o.name} — ${o.chats}`))}`]
      : []),
    '',
    '🤖 <b>AI</b>',
    `Вызовов: ${usage.calls} (из кэша ${usage.cached})`,
    `Потрачено: <b>${h(formatMoney(usage.spend, cur))}</b>${usage.saved ? ` · сэкономлено ≈ ${h(formatMoney(usage.saved, cur))}` : ''}`,
    ...(snap ? [`Баланс: ${h(formatMoney(snap.balance, cur))}`] : []),
  ]
  if (top.length) {
    lines.push('', '🏆 <b>Самые полезные чаты</b>')
    top.forEach((t, i) => lines.push(`${i + 1}. ${h(t.title)} — <b>${t.n}</b>`))
  }
  return lines.join('\n')
}

/** Claimed before sending so two workers never post the same report twice; false when this slot is already taken today. */
async function claimSlot(key: string, date: string) {
  const claimed = await q(
    `insert into alert_state (key, active, message) values ($1, false, $2)
     on conflict (key) do update set message = excluded.message, sent_at = now() where alert_state.message <> excluded.message
     returning key`,
    [key, date],
  )
  return claimed.length > 0
}

async function releaseSlot(key: string) {
  await q(`update alert_state set message = '' where key = $1`, [key])
}

/** Report for every active category that has no group of its own: they all land in the common summary group. */
async function commonCategoryReports(s: AppSettings, window?: ReportWindow) {
  const tz = s.timezone || 'Europe/Moscow'
  const categories = await q<{ id: string }>(
    `select c.id from categories c
     where c.status = 'active'
       and not exists (select 1 from category_reports r where r.category_id = c.id and r.enabled and r.chat_id = $1)
     order by c.name`,
    [s.summaryChatId?.trim() ?? ''],
  )
  let sent = 0
  for (const c of categories) {
    if (await post(s, 'summary', await buildCategoryReport(c.id, 'daily', tz, window), true)) sent += 1
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  return sent
}

/** Morning (last 24 hours) and evening (since midnight) reports: common summary plus one report per category. */
async function dailySummary(s: AppSettings) {
  if (!targetOf(s, 'summary')) return
  if (!s.notifyDailySummary && !s.summaryCategoryReports) return
  const tz = s.timezone || 'Europe/Moscow'
  const { date, hour } = localParts(tz)
  const eveningHour = s.summaryHour ?? 21
  const morningHour = s.summaryMorningHour ?? null
  const slots: { name: 'morning' | 'evening'; key: string; title: string; window?: ReportWindow }[] = []
  if (morningHour !== null && morningHour < eveningHour && hour >= morningHour && hour < eveningHour) {
    const since = new Date(Date.now() - 24 * 3_600_000)
    slots.push({
      name: 'morning',
      key: 'morning',
      title: `Утренняя сводка за последние 24 часа · ${date}`,
      window: { since, label: 'За последние 24 часа' },
    })
  }
  if (hour >= eveningHour) slots.push({ name: 'evening', key: 'evening', title: `Вечерняя сводка за ${date}` })
  for (const slot of slots) {
    if (s.notifyDailySummary) {
      const key = slot.name === 'morning' ? 'morning_summary' : 'daily_summary'
      if (await claimSlot(key, date)) {
        try {
          await post(s, 'summary', await buildSummary(s, slot.window && { since: slot.window.since, title: slot.title }), true)
        } catch (err) {
          await releaseSlot(key)
          throw err
        }
        try {
          const ncSince = slot.window?.since ?? (await localDayStart(tz))
          const ncTitle = slot.window ? `Нейрокомментинг за последние 24 часа · ${date}` : `Нейрокомментинг за ${date}`
          await post(s, 'summary', await buildNcReport(s, ncSince, ncTitle), true)
        } catch (err) {
          console.error('[reports] отчёт нейрокомментинга в сводке не отправлен:', err)
        }
      }
    }
    if (s.summaryCategoryReports) {
      const key = `common_categories_${slot.name}`
      if (await claimSlot(key, date)) {
        try {
          await commonCategoryReports(s, slot.window)
        } catch (err) {
          await releaseSlot(key)
          throw err
        }
      }
    }
  }
}

let lastRun = 0

/**
 * Alerts and the daily summary; cheap enough for every cycle but throttled to once a minute.
 * Post views need Telegram connections, so they only run where the caller hands over its client provider.
 */
export async function runReports(settings?: AppSettings, provider?: ClientProvider) {
  if (Date.now() - lastRun < 55_000) return
  lastRun = Date.now()
  const s = settings ?? (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
  if (!s) return
  const steps: [string, () => Promise<void>][] = [
    ['баланс', () => balanceAlert(s)],
    ['сводка', () => dailySummary(s)],
    // The neurocommenting report is part of the main summary; on its own it goes out only when the summary is off.
    ['отчёт нейрокомментинга', () => (s.notifyDailySummary && targetOf(s, 'summary') ? Promise.resolve() : runNcDailyReport(s))],
    ['отчёты категорий', () => runCategoryReports(s)],
    ['состав категорий', () => runCategoryRoster()],
    ['тревоги категорий', () => runCategoryAlerts(s)],
  ]
  if (targetOf(s, 'alerts')) {
    if (s.notifyOnAccountError) steps.push(['аккаунты', () => accountAlerts(s)])
    if (s.notifyOnSpamBlock ?? true) steps.push(['спамблоки', () => spamBlockAlerts(s)])
    if (s.notifyOnBotRemoved ?? true) steps.push(['бот', () => botAlerts(s)])
    steps.push(['тишина', () => silenceAlert(s)], ['нет заявок', () => noApplicationsAlert(s)], ['потеря чатов', () => chatLossAlert(s)], ['AI', () => aiErrorAlert(s)])
  }
  for (const [name, run] of steps) {
    await run().catch((err) => console.error(`[reports] ${name}:`, errorText(err)))
  }
}

/** Test message from the settings page. */
export async function sendTestReport(s: AppSettings, stream: Stream) {
  const text =
    stream === 'summary'
      ? await buildSummary(s)
      : alertHtml('🚨', {
          title: 'Тестовая тревога',
          lines: ['Сюда приходят сообщения о спамблоках, слетевших сессиях, проблемах с ботом и балансом AI, а также если по категории давно нет заявок.'],
        })
  if (!(await post(s, stream, text, true))) throw new Error(stream === 'summary' ? 'Не указана группа для сводки' : 'Не указана группа для тревог')
}

/** Manual run from the settings page. 'categories': a 24-hour report for every active category right now. 'alerts': repeats every problem that is active at this moment. */
export async function runReportsNow(s: AppSettings, kind: 'categories' | 'alerts'): Promise<{ sent: number }> {
  if (kind === 'categories') {
    const window: ReportWindow = { since: new Date(Date.now() - 24 * 3_600_000), label: 'За последние 24 часа' }
    const own = await runCategoryReportsNow(s, window)
    const common = targetOf(s, 'summary') ? await commonCategoryReports(s, window) : 0
    if (!own && !common) throw new Error('Некуда отправлять: укажите общую группу сводки или группу отчётов у категории')
    return { sent: own + common }
  }
  if (!targetOf(s, 'alerts')) throw new Error('Не указана группа для тревог')
  const startedAt = new Date()
  await q(`update alert_state set active = false where active and key not like 'cat:%'`)
  await q(`update alert_state set message = 'ok' where key like 'cat:%:acc:%'`)
  lastRun = 0
  await runReports(s)
  const row = await q1<{ n: number }>(`select count(*)::int as n from alert_state where active and sent_at >= $1`, [startedAt])
  return { sent: row?.n ?? 0 }
}
