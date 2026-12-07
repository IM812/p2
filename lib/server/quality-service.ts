import 'server-only'
import { randomBytes } from 'node:crypto'
import { normalizeText } from '../filter-engine'
import { ruleTypeMeta } from '../labels'
import { BotApiError, botCall, botIdentity, stripHtml } from '../runtime/bot'
import { botForCategory } from '../runtime/bots'
import { buildAgentReport } from '../runtime/category-agent'
import { buildCategoryReport, sendCategoryReport } from '../runtime/category-reports'
import { DEFAULT_LOSS_THRESHOLD, getChatLossReport } from '../runtime/chat-health'
import type { AppSettings, ChatStatus, ID } from '../types'
import {
  type BotGroupCheck,
  type BotGroupRole,
  type BotGroupStatus,
  type CategoryDiagnostics,
  type CategoryReportSettings,
  type DataService,
  type DiagnosticStage,
  type FeedbackRow,
  ServiceError,
  type StopWordSuggestion,
} from '../api/service'
import { q, q1, tx } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function assertCategoryId(id: unknown): asserts id is ID {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError('Категория не найдена')
}

function clampDays(days: unknown) {
  const n = Math.floor(Number(days))
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 365) : 7
}

/** Members can open a private supergroup by its numeric ID; basic groups have no such link. */
function memberLink(chatId: string) {
  return chatId.startsWith('-100') ? `https://t.me/c/${chatId.slice(4)}/1` : null
}

interface ChatMember {
  status: string
  can_send_messages?: boolean
  can_post_messages?: boolean
}

function statusOf(roles: BotGroupRole[], botStatus: string | null, canPost: boolean | null): BotGroupStatus {
  if (!botStatus) return 'unknown'
  if (botStatus === 'left' || botStatus === 'kicked') return 'left'
  if (canPost === false) return 'cannot_post'
  // Telegram only reports reactions to administrators, and only keyword posts and lead cards carry 👍/👎.
  if (botStatus !== 'administrator' && botStatus !== 'creator' && roles.some((r) => r !== 'replies')) return 'not_admin'
  return 'ok'
}

const RU_STOP = new Set(
  `это этот эта эти того тому там тут тоже также только когда если чтобы потому поэтому очень можно нужно надо есть было были была будет буду будут
  всех весь вся всё все всего меня мной мне тебя тебе него нему нее неё ними них свой свою свои своих наш наша наши ваш ваша ваши
  который которая которые которых какой какая какие такой такая такие здесь сейчас уже ещё еще даже просто где куда откуда кто что
  чем при для без под над про через после перед между около более менее много мало пожалуйста спасибо здравствуйте добрый день вечер
  привет всем кого кому сколько либо нибудь хочу хотим может могу могут нам вам ему ей им они она оно мы вы ты он она себе себя
  https http www com`.split(/\s+/),
)

function tokens(text: string) {
  const out = new Set<string>()
  for (const w of normalizeText(text).split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 4 && w.length <= 40 && /\p{L}/u.test(w) && !RU_STOP.has(w)) out.add(w)
  }
  return out
}

function snippet(text: string, word: string) {
  const flat = text.replace(/\s+/g, ' ')
  const at = normalizeText(flat).indexOf(word)
  if (at < 0) return flat.slice(0, 120)
  const start = Math.max(0, at - 50)
  return `${start > 0 ? '…' : ''}${flat.slice(start, at + word.length + 60)}${at + word.length + 60 < flat.length ? '…' : ''}`
}

const emptyRow = (): FeedbackRow => ({ applications: 0, rated: 0, up: 0, down: 0, disagreed: 0 })

interface ReportDbRow {
  enabled: boolean
  bot_id: ID | null
  chat_id: string
  topic_id: number | null
  period: 'daily' | 'weekly' | 'monthly'
  hour: number
  weekday: number
  agent_enabled: boolean
  alerts_enabled: boolean
  invite_notify: boolean
  bind_code: string | null
  last_sent_at: Date | null
  last_error: string | null
}

const toReport = (r: ReportDbRow): CategoryReportSettings => ({
  enabled: r.enabled,
  botId: r.bot_id,
  chatId: r.chat_id,
  topicId: r.topic_id,
  period: r.period,
  hour: r.hour,
  weekday: r.weekday,
  agentEnabled: r.agent_enabled,
  alertsEnabled: r.alerts_enabled,
  inviteNotify: r.invite_notify ?? true,
  bindCode: r.bind_code ?? '',
  lastSentAt: r.last_sent_at ? new Date(r.last_sent_at).toISOString() : null,
  lastError: r.last_error,
})

/** The row always exists with a bind code, so the panel can offer the "add bot to group" link before anything is saved. */
async function loadReport(categoryId: ID) {
  if (!(await q1('select 1 from categories where id = $1', [categoryId]))) throw new ServiceError('Категория не найдена')
  const row = await q1<ReportDbRow>('select * from category_reports where category_id = $1', [categoryId])
  if (row?.bind_code) return row
  return (await q1<ReportDbRow>(
    `insert into category_reports (category_id, bind_code) values ($1, $2)
     on conflict (category_id) do update set bind_code = coalesce(category_reports.bind_code, excluded.bind_code)
     returning *`,
    [categoryId, randomBytes(9).toString('base64url')],
  ))!
}

async function workspaceTz() {
  const s = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  return s?.data?.timezone || 'Europe/Moscow'
}

const CHAT_ID_RE = /^(-?\d{5,20}|@[A-Za-z]\w{3,31})$/

export const qualityService: Pick<
  DataService,
  | 'checkCategoryBotGroups'
  | 'getFeedbackReport'
  | 'getChatLossReport'
  | 'suggestStopWords'
  | 'addStopWords'
  | 'getCategoryDiagnostics'
  | 'reprocessCategory'
  | 'getCategoryReport'
  | 'updateCategoryReport'
  | 'previewCategoryReport'
  | 'previewCategoryAgent'
  | 'sendCategoryReportNow'
> = {
  async getCategoryReport(categoryId) {
    assertCategoryId(categoryId)
    return toReport(await loadReport(categoryId))
  },

  async updateCategoryReport(categoryId, patch) {
    assertCategoryId(categoryId)
    if (!patch || typeof patch !== 'object') throw new ServiceError('Некорректные настройки отчёта')
    const cur = await loadReport(categoryId)
    const next: ReportDbRow = { ...cur }
    if (patch.enabled !== undefined) next.enabled = !!patch.enabled
    if (patch.botId !== undefined) {
      if (patch.botId !== null && (typeof patch.botId !== 'string' || !UUID_RE.test(patch.botId))) throw new ServiceError('Бот не найден')
      if (patch.botId && !(await q1('select 1 from bots where id = $1', [patch.botId]))) throw new ServiceError('Бот не найден')
      next.bot_id = patch.botId
    }
    if (patch.chatId !== undefined) {
      const chatId = String(patch.chatId ?? '').trim()
      if (chatId && !CHAT_ID_RE.test(chatId)) throw new ServiceError('ID группы — число вида -100… или @username')
      next.chat_id = chatId
    }
    if (patch.topicId !== undefined) {
      const t = patch.topicId === null ? null : Math.floor(Number(patch.topicId))
      if (t !== null && !(Number.isFinite(t) && t > 0)) throw new ServiceError('Некорректная тема')
      next.topic_id = t
    }
    if (patch.period !== undefined) {
      if (patch.period !== 'daily' && patch.period !== 'weekly' && patch.period !== 'monthly') throw new ServiceError('Некорректный период')
      next.period = patch.period
    }
    if (patch.hour !== undefined) {
      const h = Math.floor(Number(patch.hour))
      if (!(h >= 0 && h <= 23)) throw new ServiceError('Час — от 0 до 23')
      next.hour = h
    }
    if (patch.weekday !== undefined) {
      const w = Math.floor(Number(patch.weekday))
      if (!(w >= 1 && w <= 7)) throw new ServiceError('Некорректный день недели')
      next.weekday = w
    }
    if (patch.agentEnabled !== undefined) next.agent_enabled = !!patch.agentEnabled
    if (patch.alertsEnabled !== undefined) next.alerts_enabled = !!patch.alertsEnabled
    if (patch.inviteNotify !== undefined) next.invite_notify = !!patch.inviteNotify
    if (next.enabled && !next.chat_id) throw new ServiceError('Укажите группу, куда бот будет присылать отчёт')

    const row = await q1<ReportDbRow>(
      `insert into category_reports (category_id, enabled, bot_id, chat_id, topic_id, period, hour, weekday, agent_enabled, alerts_enabled, invite_notify, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       on conflict (category_id) do update set enabled = excluded.enabled, bot_id = excluded.bot_id, chat_id = excluded.chat_id,
         topic_id = excluded.topic_id, period = excluded.period, hour = excluded.hour, weekday = excluded.weekday,
         agent_enabled = excluded.agent_enabled, alerts_enabled = excluded.alerts_enabled, invite_notify = excluded.invite_notify,
         -- A new period would otherwise wait for the next date key computed under the old one.
         last_sent_key = case when category_reports.period <> excluded.period then '' else category_reports.last_sent_key end,
         updated_at = now()
       returning *`,
      [categoryId, next.enabled, next.bot_id, next.chat_id, next.topic_id, next.period, next.hour, next.weekday, next.agent_enabled, next.alerts_enabled, next.invite_notify ?? true],
    )
    return toReport(row!)
  },

  async previewCategoryReport(categoryId) {
    assertCategoryId(categoryId)
    const cur = await loadReport(categoryId)
    return { text: stripHtml(await buildCategoryReport(categoryId, cur.period, await workspaceTz())) }
  },

  async previewCategoryAgent(categoryId) {
    assertCategoryId(categoryId)
    await loadReport(categoryId)
    return { text: await buildAgentReport(categoryId, await workspaceTz()) }
  },

  async sendCategoryReportNow(categoryId) {
    assertCategoryId(categoryId)
    const cur = await loadReport(categoryId)
    if (!cur.chat_id) throw new ServiceError('Сначала укажите группу и сохраните настройки')
    try {
      await sendCategoryReport(
        { category_id: categoryId, bot_id: cur.bot_id, chat_id: cur.chat_id, topic_id: cur.topic_id, period: cur.period, agent_enabled: cur.agent_enabled },
        await workspaceTz(),
      )
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : String(err))
    }
    await q('update category_reports set last_error = null where category_id = $1', [categoryId])
    return { ok: true }
  },

  async checkCategoryBotGroups(categoryId, live = false) {
    assertCategoryId(categoryId)
    const cat = await q1<{
      bot_id: ID | null
      bot_chat_id: string | null
      bot_keywords_chat: string | null
      bot_applications_chat: string | null
      bot_replies_chat: string | null
      bot_send_replies: boolean
    }>(
      `select bot_id, bot_chat_id, bot_keywords_chat, bot_applications_chat, bot_replies_chat, bot_send_replies from categories where id = $1`,
      [categoryId],
    )
    if (!cat) throw new ServiceError('��атегория не найдена')

    const pick = (own: string | null) => (own?.trim() || cat.bot_chat_id?.trim() || '') as string
    const roleTargets: [BotGroupRole, string][] = [
      ['keywords', pick(cat.bot_keywords_chat)],
      ['applications', pick(cat.bot_applications_chat)],
      ...(cat.bot_send_replies ? ([['replies', pick(cat.bot_replies_chat)]] as [BotGroupRole, string][]) : []),
    ]
    const byChat = new Map<string, BotGroupRole[]>()
    for (const [role, chatId] of roleTargets) if (chatId) byChat.set(chatId, [...(byChat.get(chatId) ?? []), role])
    if (byChat.size === 0) return { botUsername: null, live, groups: [] }

    const ids = [...byChat.keys()]
    const stored = await q<{ chat_id: string; title: string; bot_status: string | null; can_post: boolean | null }>(
      `select bc.chat_id, bc.title, coalesce(bm.bot_status, bc.bot_status) as bot_status, coalesce(bm.can_post, bc.can_post) as can_post
       from bot_chats bc
       left join bot_chat_members bm on bm.chat_id = bc.chat_id
         and bm.bot_id = coalesce($2::uuid, (select b.id from bots b order by b.created_at limit 1))
       where bc.chat_id = any($1)`,
      [ids, cat.bot_id],
    )
    const known = new Map(stored.map((r) => [r.chat_id, r]))

    let bot: Awaited<ReturnType<typeof botForCategory>> | null = null
    let botTelegramId: number | null = null
    let botUsername: string | null = null
    try {
      bot = await botForCategory(cat.bot_id)
      botUsername = bot.username || null
      if (live) botTelegramId = (await botIdentity(bot.token)).id
    } catch (err) {
      if (live) throw new ServiceError(err instanceof Error ? err.message : String(err))
    }

    const groups: BotGroupCheck[] = []
    for (const chatId of ids) {
      const roles = byChat.get(chatId)!
      const row = known.get(chatId)
      let title = row?.title ?? chatId
      let botStatus = row?.bot_status ?? null
      let canPost = row?.can_post ?? null
      let link = memberLink(chatId)
      let error: string | null = null

      if (live && bot && botTelegramId) {
        try {
          const member = await botCall<ChatMember>(bot.token, 'getChatMember', { chat_id: chatId, user_id: botTelegramId }, 8_000)
          botStatus = member.status
          canPost =
            member.status === 'left' || member.status === 'kicked'
              ? false
              : member.status === 'restricted'
                ? member.can_send_messages !== false
                : member.can_post_messages !== false
          const chat = await botCall<{ title?: string; username?: string; invite_link?: string }>(bot.token, 'getChat', { chat_id: chatId }, 8_000).catch(() => null)
          if (chat?.title) title = chat.title
          if (chat?.username) link = `https://t.me/${chat.username}`
          else if (chat?.invite_link) link = chat.invite_link
          if (row) {
            await q(
              `insert into bot_chat_members (bot_id, chat_id, bot_status, can_post) values ($1, $2, $3, $4)
               on conflict (bot_id, chat_id) do update set bot_status = excluded.bot_status, can_post = excluded.can_post, updated_at = now()`,
              [bot.id, chatId, botStatus, canPost],
            )
          }
        } catch (err) {
          // "chat not found" / "bot is not a member" both mean the bot cannot reach the group.
          botStatus = 'left'
          canPost = false
          error = err instanceof BotApiError || err instanceof Error ? err.message : String(err)
        }
      }

      groups.push({ chatId, title, roles, status: statusOf(roles, botStatus, canPost), link, error })
    }
    return { botUsername, live, groups }
  },

  async getChatLossReport() {
    const s = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
    return getChatLossReport(s?.data?.timezone || 'Europe/Moscow', s?.data?.alertLostChatsPerDay ?? DEFAULT_LOSS_THRESHOLD)
  },

  async getFeedbackReport(days) {
    const d = clampDays(days)
    const [verdictsByCat, verdictsByChat, appsByCat, appsByChat, categories] = await Promise.all([
      q<{ category_id: ID | null; rated: number; up: number; down: number; disagreed: number }>(
        `select category_id, count(*)::int as rated, count(*) filter (where human_relevant)::int as up,
                count(*) filter (where not human_relevant)::int as down,
                count(*) filter (where ai_relevant is not null and ai_relevant <> human_relevant)::int as disagreed
         from ai_feedback where updated_at >= now() - make_interval(days => $1) group by category_id`,
        [d],
      ),
      q<{ chat_id: ID | null; title: string; status: ChatStatus | null; rated: number; up: number; down: number; disagreed: number }>(
        `select m.chat_id, max(coalesce(c.title, f.chat_title)) as title, max(c.status) as status, count(*)::int as rated,
                count(*) filter (where f.human_relevant)::int as up, count(*) filter (where not f.human_relevant)::int as down,
                count(*) filter (where f.ai_relevant is not null and f.ai_relevant <> f.human_relevant)::int as disagreed
         from ai_feedback f
         left join incoming_messages m on m.id = f.message_id
         left join telegram_chats c on c.id = m.chat_id
         where f.updated_at >= now() - make_interval(days => $1)
         group by m.chat_id, case when m.chat_id is null then f.chat_title end`,
        [d],
      ),
      q<{ category_id: ID; n: number }>(
        `select category_id, count(*)::int as n from applications where created_at >= now() - make_interval(days => $1) group by category_id`,
        [d],
      ),
      q<{ chat_id: ID; n: number }>(
        `select chat_id, count(*)::int as n from applications where created_at >= now() - make_interval(days => $1) group by chat_id`,
        [d],
      ),
      q<{ id: ID; name: string }>(`select id, name from categories order by name`),
    ])

    const totals = emptyRow()
    const catRows = new Map(categories.map((c) => [c.id, { ...emptyRow(), categoryId: c.id, name: c.name }]))
    for (const a of appsByCat) {
      const row = catRows.get(a.category_id)
      if (row) row.applications = a.n
      totals.applications += a.n
    }
    for (const v of verdictsByCat) {
      totals.rated += v.rated
      totals.up += v.up
      totals.down += v.down
      totals.disagreed += v.disagreed
      const row = v.category_id ? catRows.get(v.category_id) : null
      if (row) Object.assign(row, { rated: v.rated, up: v.up, down: v.down, disagreed: v.disagreed })
    }

    const appsChat = new Map(appsByChat.map((a) => [a.chat_id, a.n]))
    const chats = verdictsByChat
      .map((v) => ({
        chatId: v.chat_id,
        title: v.title || 'Без названия',
        status: v.status,
        rated: v.rated,
        up: v.up,
        down: v.down,
        disagreed: v.disagreed,
        applications: v.chat_id ? (appsChat.get(v.chat_id) ?? 0) : 0,
      }))
      .sort((a, b) => b.down - a.down || b.down / b.rated - a.down / a.rated || b.rated - a.rated)
      .slice(0, 50)

    return {
      days: d,
      totals,
      categories: [...catRows.values()].filter((r) => r.applications > 0 || r.rated > 0).sort((a, b) => b.down - a.down || b.rated - a.rated),
      chats,
    }
  },

  async suggestStopWords(categoryId) {
    assertCategoryId(categoryId)
    const [neg, pos, rules] = await Promise.all([
      q<{ text: string }>(
        `select text from ai_feedback where category_id = $1 and not human_relevant order by updated_at desc limit 400`,
        [categoryId],
      ),
      q<{ text: string }>(
        `(select text from ai_feedback where category_id = $1 and human_relevant order by updated_at desc limit 400)
         union
         (select m.text from applications ap join incoming_messages m on m.id = ap.message_id
          where ap.category_id = $1 and ap.status <> 'dismissed' order by ap.created_at desc limit 600)`,
        [categoryId],
      ),
      q<{ type: string; values: string[] }>(`select type, "values" from filter_rules where category_id = $1 and active`, [categoryId]),
    ])

    const stops = rules.filter((r) => r.type === 'exclude_any').flatMap((r) => r.values.map(normalizeText))
    const keywords = rules.filter((r) => r.type !== 'exclude_any').flatMap((r) => r.values.map(normalizeText))

    const negCount = new Map<string, { n: number; example: string }>()
    for (const { text } of neg) {
      for (const w of tokens(text)) {
        const cur = negCount.get(w)
        if (cur) cur.n++
        else negCount.set(w, { n: 1, example: text })
      }
    }
    const posCount = new Map<string, number>()
    for (const { text } of pos) for (const w of tokens(text)) posCount.set(w, (posCount.get(w) ?? 0) + 1)

    const negTotal = neg.length
    const posTotal = Math.max(pos.length, 1)
    const suggestions: StopWordSuggestion[] = []
    for (const [word, { n, example }] of negCount) {
      if (n < 2) continue
      const up = posCount.get(word) ?? 0
      // A word that shows up in accepted leads nearly as often would cut real applications too.
      if (up / posTotal > (n / negTotal) * 0.25) continue
      if (stops.some((s) => s && word.includes(s))) continue
      if (keywords.some((k) => k && (word.includes(k) || k.includes(word)))) continue
      suggestions.push({ word, down: n, up, example: snippet(example, word) })
    }
    suggestions.sort((a, b) => b.down - b.up * 2 - (a.down - a.up * 2) || a.word.localeCompare(b.word))
    return { downTotal: negTotal, upTotal: pos.length, suggestions: suggestions.slice(0, 24) }
  },

  async addStopWords(categoryId, words) {
    assertCategoryId(categoryId)
    if (!Array.isArray(words)) throw new ServiceError('Не выбраны слова')
    const clean = [...new Set(words.map((w) => normalizeText(String(w)).trim()).filter((w) => w && w.length <= 64))].slice(0, 100)
    if (clean.length === 0) throw new ServiceError('Не выбраны слова')
    return tx(async (client) => {
      if (!(await q1('select 1 from categories where id = $1', [categoryId], client))) throw new ServiceError('Категория не найдена')
      const rule = await q1<{ id: ID; name: string; values: string[] }>(
        `select id, name, "values" from filter_rules where category_id = $1 and chat_id is null and type = 'exclude_any'
         order by created_at limit 1 for update`,
        [categoryId],
        client,
      )
      const existing = new Set((rule?.values ?? []).map(normalizeText))
      const fresh = clean.filter((w) => !existing.has(w))
      if (fresh.length === 0) return { added: 0 }
      if (rule) {
        await q(`update filter_rules set "values" = $2 where id = $1`, [rule.id, [...rule.values, ...fresh]], client)
      } else {
        await q(
          `insert into filter_rules (category_id, chat_id, name, type, match_mode, "values", priority, active)
           values ($1, null, $2, 'exclude_any', 'substring', $3, 50, true)`,
          [categoryId, ruleTypeMeta.exclude_any.label, fresh],
          client,
        )
      }
      await q(
        'insert into category_changes (category_id, author, summary) values ($1, $2, $3)',
        [categoryId, 'Администратор', `Стоп-слова по 👎: ${fresh.join(', ')}`],
        client,
      )
      return { added: fresh.length }
    })
  },

  async reprocessCategory(categoryId, days) {
    assertCategoryId(categoryId)
    const d = Math.min(clampDays(days), 14)
    return tx(async (client) => {
      // next_attempt_at = received_at keeps fresh messages ahead of the replay in the worker queue (it takes the newest first).
      const rows = await q<{ message_id: ID }>(
        `update processing_results r set status = 'pending', outcome = null, failed_stage = null, rejection_reason = null,
           filter_passed = null, filter_matches = '[]'::jsonb, filtered_at = null, ai1 = null, ai1_at = null, ai2 = null, ai2_at = null,
           error = null, attempts = 0, locked_at = null, next_attempt_at = least(m.received_at, now()), updated_at = now()
         from incoming_messages m
         where m.id = r.message_id and m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
           and r.status in ('done', 'failed') and r.outcome is distinct from 'application'
           and r.rejection_reason is distinct from 'Оператор отметил 👎'
           and not exists (select 1 from applications a where a.message_id = m.id)
         returning r.message_id`,
        [categoryId, d],
        client,
      )
      await q(
        'insert into category_changes (category_id, author, summary) values ($1, $2, $3)',
        [categoryId, 'Администратор', `Перепроверка сообщений за ${d} дн.: ${rows.length} в очереди`],
        client,
      )
      return { queued: rows.length }
    })
  },

  async getCategoryDiagnostics(categoryId, days) {
    assertCategoryId(categoryId)
    const d = clampDays(days)
    const [stageRows, reasons, samples, last] = await Promise.all([
      q<{ stage: DiagnosticStage; n: number }>(
        `select case
           when r.outcome is null then case when r.status = 'failed' then 'error' else 'pending' end
           when r.outcome = 'application' then 'application'
           when r.outcome = 'error' then 'error'
           when r.outcome = 'ai1_rejected' and r.rejection_reason = 'Оператор отметил 👎' then 'operator'
           when r.outcome = 'ai1_rejected' and r.rejection_reason like 'AI № 1: уверенность%' then 'ai1_confidence'
           when r.outcome = 'ai1_rejected' then 'ai1_rejected'
           when r.rejection_reason like 'Стоп-слово%' then 'stop_word'
           when r.rejection_reason like 'Повтор%' then 'duplicate'
           when r.rejection_reason like 'Достигнут лимит%' then 'limit'
           when r.rejection_reason like 'Нет обязательных слов%' or r.rejection_reason = 'Не найдено ни одного ключевого слова' then 'no_keyword'
           when r.rejection_reason = 'Для категории нет активных правил фильтрации' or r.rejection_reason like '%приостановлена'
             or r.rejection_reason = 'Чату не назначена категория' then 'config'
           else 'filter_other' end as stage,
           count(*)::int as n
         from incoming_messages m join processing_results r on r.message_id = m.id
         where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
         group by 1`,
        [categoryId, d],
      ),
      q<{ reason: string; n: number }>(
        `select r.rejection_reason as reason, count(*)::int as n
         from incoming_messages m join processing_results r on r.message_id = m.id
         where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
           and r.outcome = 'filtered_out' and r.rejection_reason is not null
         group by 1 order by 2 desc limit 8`,
        [categoryId, d],
      ),
      q<{ id: ID; text: string; reason: string; at: Date }>(
        `select m.id, left(m.text, 400) as text, r.rejection_reason as reason, m.received_at as at
         from incoming_messages m join processing_results r on r.message_id = m.id
         where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
           and r.outcome = 'ai1_rejected' and r.rejection_reason like 'AI № 1:%'
         order by m.received_at desc limit 5`,
        [categoryId, d],
      ),
      q1<{ at: Date | null }>(`select max(received_at) as at from incoming_messages where category_id = $1`, [categoryId]),
    ])

    const diagnostics: CategoryDiagnostics = {
      days: d,
      received: stageRows.reduce((s, r) => s + r.n, 0),
      lastReceivedAt: last?.at ? new Date(last.at).toISOString() : null,
      stages: stageRows.map((r) => ({ stage: r.stage, count: r.n })),
      filterReasons: reasons.map((r) => ({ reason: r.reason, count: r.n })),
      ai1Samples: samples.map((s) => ({ messageId: s.id, text: s.text, reason: s.reason, at: new Date(s.at).toISOString() })),
    }
    return diagnostics
  },
}
