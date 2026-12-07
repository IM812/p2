import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDbBackup } from '../server/backup'
import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { BotApiError, botCall, botSendDocument } from './bot'
import { type BotRow, listBotRows } from './bots'
import { type ReportWindow, sendCategoryReport } from './category-reports'
import { logEvent } from './events'
import { applyHumanVerdict } from './feedback'
import { followGroupMigration } from './group-migration'
import { ncChannelsReportParts, ncViewsReportParts } from './nc-monitor'

interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  title?: string
  is_forum?: boolean
}

interface TgMessage {
  message_id: number
  message_thread_id?: number
  is_topic_message?: boolean
  chat: TgChat
  from?: { id: number; is_bot?: boolean }
  text?: string
  forum_topic_created?: { name: string }
  forum_topic_edited?: { name?: string }
  reply_to_message?: { forum_topic_created?: { name: string } }
  migrate_to_chat_id?: number
  migrate_from_chat_id?: number
}

interface TgReaction {
  type: string
  emoji?: string
}

interface TgUpdate {
  update_id: number
  message?: TgMessage
  message_reaction?: {
    chat: TgChat
    message_id: number
    user?: { id: number; is_bot: boolean; first_name?: string; username?: string }
    /** Set instead of `user` when an anonymous admin (or the group itself) reacts. */
    actor_chat?: TgChat
    old_reaction: TgReaction[]
    new_reaction: TgReaction[]
  }
  my_chat_member?: {
    chat: TgChat
    old_chat_member?: { status: string }
    new_chat_member: { status: string; can_post_messages?: boolean; can_send_messages?: boolean }
  }
}

async function upsertChat(botId: ID, chat: TgChat, status?: string, canPost?: boolean) {
  if (chat.type === 'private') return
  await q(
    `insert into bot_chats (chat_id, title, type, is_forum, bot_status, can_post) values ($1, $2, $3, $4, coalesce($5, 'member'), coalesce($6, true))
     on conflict (chat_id) do update set title = excluded.title, type = excluded.type, is_forum = excluded.is_forum, updated_at = now()`,
    [String(chat.id), chat.title ?? String(chat.id), chat.type, !!chat.is_forum, status ?? null, canPost ?? null],
  )
  await q(
    `insert into bot_chat_members (bot_id, chat_id, bot_status, can_post) values ($1, $2, coalesce($3, 'member'), coalesce($4, true))
     on conflict (bot_id, chat_id) do update set bot_status = coalesce($3, bot_chat_members.bot_status),
       can_post = coalesce($4, bot_chat_members.can_post), updated_at = now()`,
    [botId, String(chat.id), status ?? null, canPost ?? null],
  )
}

async function upsertTopic(chatId: string, topicId: number, name: string | null) {
  await q(
    `insert into bot_topics (chat_id, topic_id, name) values ($1, $2, $3)
     on conflict (chat_id, topic_id) do update set name = coalesce(excluded.name, bot_topics.name), updated_at = now()`,
    [chatId, topicId, name],
  )
}

function idReply(m: TgMessage, topicName: string | null) {
  const lines = [`ID группы: ${m.chat.id}`]
  if (m.is_topic_message && m.message_thread_id) lines.push(`ID топика: ${m.message_thread_id}${topicName ? ` («${topicName}»)` : ''}`)
  else if (m.chat.is_forum) lines.push('Это общий топик группы — для него поле «ID топика» оставьте пустым.')
  lines.push('', 'Группа и топики уже появились в панели: Категория → Доставка → «Куда бот присылает».')
  return lines.join('\n')
}

function joinGreeting(chat: TgChat, promoted: boolean) {
  const lines = [promoted ? 'Теперь я администратор — вижу 👍/👎 под заявками.' : 'Привет! Я подключён к парсеру.', '', `ID группы: ${chat.id}`]
  if (chat.is_forum) lines.push('Это группа с топиками: чтобы узнать ID топика, напишите /id внутри нужного топика.')
  lines.push('', 'Группа уже появилась в панели: Категория → Доставка → «Куда бот присылает» и Настройки → «Отчёты в Telegram».')
  if (!promoted) lines.push('Сделайте меня администратором: так я вижу реакции 👍/👎 и отвечаю на /id. Пока я не админ, Telegram передаёт мне только /id@имя_бота.')
  return lines.join('\n')
}

/** Replies in a group; if it was upgraded to a supergroup, records the new ID and repeats the reply there. */
async function sendFollowingMigration(bot: BotRow, chat: TgChat, params: Record<string, unknown>, text: (chat: TgChat) => string) {
  try {
    await botCall(bot.token, 'sendMessage', { ...params, chat_id: chat.id, text: text(chat) })
  } catch (err) {
    if (!(err instanceof BotApiError) || !err.migrateTo) throw err
    const moved: TgChat = { ...chat, id: err.migrateTo, type: 'supergroup' }
    await upsertChat(bot.id, moved, 'administrator', true)
    await followGroupMigration(String(chat.id), String(moved.id))
    // The topic ID belongs to the old chat, so the retry goes to the general thread.
    const { message_thread_id: _thread, ...rest } = params
    await botCall(bot.token, 'sendMessage', { ...rest, chat_id: moved.id, text: text(moved) })
  }
}

/** In a group with several bots, `/cmd@other_bot` belongs to the other bot. */
function command(text: string | undefined, bot: BotRow) {
  const m = /^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec((text ?? '').trim())
  if (!m) return null
  if (m[2] && bot.username && m[2].toLowerCase() !== bot.username.toLowerCase()) return null
  const name = m[1].toLowerCase()
  const arg = (m[3] ?? '').trim()
  const addressed = Boolean(m[2])
  // `/report_all` is the menu form of `/report все`.
  return name === 'report_all' ? { name: 'report', arg: `все ${arg}`.trim(), addressed } : { name, arg, addressed }
}

/** A bare `/views` in a group with several of our bots reaches each of them; only the oldest bot present answers. */
async function anotherBotAnswers(bot: BotRow, chatId: string) {
  const row = await q1<{ id: ID }>(
    `select b.id from bot_chat_members m join bots b on b.id = m.bot_id
     where m.chat_id = $1 and m.bot_status not in ('left', 'kicked') and m.can_post
     order by b.created_at, b.id limit 1`,
    [chatId],
  )
  return Boolean(row && row.id !== bot.id)
}

async function workspaceTz() {
  const s = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  return s?.data?.timezone || 'Europe/Moscow'
}

function replyParams(m: TgMessage) {
  return {
    ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  }
}

const BIND_CODE_RE = /^[\w-]{8,64}$/

/** `/start <code>` arrives when the bot is added through t.me/<bot>?startgroup=<code>: the group becomes the category's report group. */
async function bindReportGroup(bot: BotRow, m: TgMessage, code: string) {
  const row = BIND_CODE_RE.test(code)
    ? await q1<{ category_id: ID; name: string; hour: number; period: string; weekday: number }>(
        `select r.category_id, c.name, r.hour, r.period, r.weekday from category_reports r join categories c on c.id = r.category_id where r.bind_code = $1`,
        [code],
      )
    : null
  if (!row) {
    await sendFollowingMigration(bot, m.chat, replyParams(m), () => 'Код привязки не подошёл. Возьмите свежую ссылку в панели: Категория → Отчёты → «Привязать группу».')
    return
  }
  const topicId = m.is_topic_message && m.message_thread_id ? m.message_thread_id : null
  await q(
    `update category_reports set bot_id = $2, chat_id = $3, topic_id = $4, enabled = true, last_error = null, updated_at = now() where category_id = $1`,
    [row.category_id, bot.id, String(m.chat.id), topicId],
  )
  await logEvent({ level: 'info', type: 'settings_changed', categoryId: row.category_id, summary: `Группа «${m.chat.title ?? m.chat.id}» привязана к отчётам категории «${row.name}»` }).catch(() => undefined)
  const at = `${String(row.hour).padStart(2, '0')}:00`
  const days = ['понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу', 'воскресенье']
  const when =
    row.period === 'weekly'
      ? `Раз в неделю, в ${days[row.weekday - 1] ?? 'понедельник'} в ${at}`
      : row.period === 'monthly'
        ? `Раз в месяц, 1-го числа в ${at}`
        : `Каждый день в ${at}`
  const mention = bot.username ? `@${bot.username}` : ''
  await sendFollowingMigration(bot, m.chat, replyParams(m), (chat) =>
    [
      `Готово: эта группа — отчёты категории «${row.name}».`,
      '',
      `${when} пришлю отчёт: какие аккаунты назначены и в каких ролях, их состояние, спамблоки и баны, сколько приглашено, заявки и чаты.`,
      'О спамблоке, бане или слетевшей сессии аккаунта этой категории напишу сразу.',
      '',
      `Команды: /report${mention} — отчёт прямо сейчас, /category${mention} — какая категория здесь.`,
      ...(chat.id !== m.chat.id ? ['', 'Группа стала супергруппой — я переключился на её новый ID.'] : []),
    ].join('\n'),
  )
}

async function reportsOfChat(chatId: string) {
  return q<{ category_id: ID; name: string; bot_id: ID | null; chat_id: string; topic_id: number | null; period: 'daily' | 'weekly' | 'monthly'; agent_enabled: boolean; enabled: boolean }>(
    `select r.category_id, c.name, r.bot_id, r.chat_id, r.topic_id, r.period, r.agent_enabled, r.enabled
     from category_reports r join categories c on c.id = r.category_id where r.chat_id = $1 order by c.name`,
    [chatId],
  )
}

const NOT_BOUND = 'Эта группа пока не привязана к категории. В панели откройте Категория → Отчёты и нажмите «Привязать группу».'

const REPORT_USAGE =
  'Период: /report 24ч, /report 3д, /report неделя, /report месяц (до 30 дней). Без периода — как в отчёте по расписанию. /report пришлёт отчёты по всем активным категориям, /report название — только одну.'

const BOT_COMMANDS = [
  { command: 'report', description: 'Отчёты по всем категориям (24ч, 3д, неделя, месяц)' },
  { command: 'report_all', description: 'То же, что /report: все активные категории' },
  { command: 'category', description: 'Какая категория привязана к этой группе' },
  { command: 'id', description: 'ID группы и топика' },
]

const BACKUP_COMMAND = { command: 'backup', description: 'Свежий бэкап базы файлом (только для админов)' }

const commandsRegistered = new Set<string>()

// A command list saved earlier for a narrower scope (set through BotFather or older code) hides the default one,
// so the same list goes to every scope.
const COMMAND_SCOPES = [{ type: 'default' }, { type: 'all_private_chats' }, { type: 'all_group_chats' }, { type: 'all_chat_administrators' }]

/** Fills the "/" menu in Telegram; repeated at most once per bot per server process. */
async function registerCommands(bot: BotRow) {
  if (commandsRegistered.has(bot.id)) return
  commandsRegistered.add(bot.id)
  // /backup is offered only in private chats; in groups it just points there.
  const results = await Promise.allSettled(
    COMMAND_SCOPES.map((scope) =>
      botCall(bot.token, 'setMyCommands', { commands: scope.type === 'all_private_chats' ? [...BOT_COMMANDS, BACKUP_COMMAND] : BOT_COMMANDS, scope }),
    ),
  )
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed.length) {
    commandsRegistered.delete(bot.id)
    console.error('[bot] setMyCommands failed', failed.map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason))).join('; '))
  }
}
const WINDOW_WORDS: Record<string, number> = { сутки: 24, день: 24, day: 24, неделя: 168, неделю: 168, week: 168, месяц: 720, month: 720 }
const MAX_WINDOW_HOURS = 720

/** `24ч`, `3д`, `3` (days), `неделя`… → window; null if the text is not a period. */
function parseWindow(text: string): ReportWindow | null {
  const t = text.trim().toLowerCase()
  let hours = WINDOW_WORDS[t]
  let label = ''
  if (hours) label = hours % 24 === 0 && hours > 24 ? `За последние ${hours / 24} дн.` : 'За последние 24 часа'
  else {
    const m = /^(\d{1,3})\s*(h|ч|d|д)?$/.exec(t)
    if (!m) return null
    const n = Number(m[1])
    const hourly = m[2] === 'h' || m[2] === 'ч'
    hours = hourly ? n : n * 24
    label = hourly ? `За последние ${n} ч` : `За последние ${n} дн.`
  }
  if (hours < 1 || hours > MAX_WINDOW_HOURS) return null
  return { since: new Date(Date.now() - hours * 3_600_000), label }
}

async function reportCommand(bot: BotRow, m: TgMessage, kind: 'report' | 'category', arg = '') {
  const window = kind === 'report' && arg ? parseWindow(arg.split(/\s+/)[0]) : undefined
  if (kind === 'report' && arg && !window) {
    await sendFollowingMigration(bot, m.chat, replyParams(m), () => REPORT_USAGE)
    return
  }
  const rows = await reportsOfChat(String(m.chat.id))
  if (!rows.length) {
    await sendFollowingMigration(bot, m.chat, replyParams(m), () => NOT_BOUND)
    return
  }
  if (kind === 'category') {
    const text = rows.length === 1
      ? `Эта группа — отчёты категории «${rows[0].name}»${rows[0].enabled ? '' : ' (отчёты по расписанию выключены)'}.`
      : `Эта группа получает отчёты категорий:\n${rows.map((r) => `• ${r.name}${r.enabled ? '' : ' (выключены)'}`).join('\n')}`
    await sendFollowingMigration(bot, m.chat, replyParams(m), () => text)
    return
  }
  const tz = await workspaceTz()
  for (const r of rows) {
    try {
      // Sent by the bot the command came to, into the topic it was asked in.
      await sendCategoryReport({ ...r, bot_id: bot.id, topic_id: m.is_topic_message && m.message_thread_id ? m.message_thread_id : r.topic_id }, tz, window ?? undefined)
    } catch (err) {
      await sendFollowingMigration(bot, m.chat, replyParams(m), () => `Не удалось собрать отчёт «${r.name}»: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

/** Private reports go only to people who are members of a group a category already reports to. */
async function isReportReader(bot: BotRow, userId: number) {
  const chats = await q<{ chat_id: string }>(`select distinct chat_id from category_reports where chat_id <> ''`)
  for (const c of chats) {
    try {
      const member = await botCall<{ status: string }>(bot.token, 'getChatMember', { chat_id: c.chat_id, user_id: userId })
      if (!['left', 'kicked'].includes(member.status)) return true
    } catch {
      // The bot is not in that group any more: it cannot vouch for anyone there.
    }
  }
  return false
}

const ALL_WORD_RE = /(^|\s)(все|всё|all)(?=\s|$)/i

/** The dump holds sessions and tokens, so only Telegram users listed in BACKUP_TG_USER_IDS get it, and only in a private chat. */
function backupAllowedIds() {
  return new Set((process.env.BACKUP_TG_USER_IDS ?? '').split(/[\s,;]+/).filter(Boolean))
}

async function backupCommand(bot: BotRow, m: TgMessage) {
  const reply = (text: string) => botCall(bot.token, 'sendMessage', { chat_id: m.chat.id, text })
  if (m.chat.type !== 'private') {
    await sendFollowingMigration(bot, m.chat, replyParams(m), () => 'Бэкап присылаю только в личке: напишите /backup боту напрямую.')
    return
  }
  const userId = String(m.from?.id ?? m.chat.id)
  const allowed = backupAllowedIds()
  if (!allowed.has(userId)) {
    await reply(
      allowed.size === 0
        ? `Бэкап не включён. Ваш Telegram ID: ${userId}. Добавьте его в переменную окружения BACKUP_TG_USER_IDS (несколько ID через запятую) и перезапустите воркер.`
        : `Нет доступа. Ваш Telegram ID: ${userId}. Чтобы получать бэкапы, добавьте его в BACKUP_TG_USER_IDS.`,
    )
    return
  }
  await reply('Делаю бэкап базы, это займёт до минуты…')
  const dir = await mkdtemp(path.join(tmpdir(), 'tg-backup-'))
  try {
    const backup = await createDbBackup({ outDir: dir })
    const stamp = backup.createdAt.slice(0, 16).replace('T', '_').replace(':', '-')
    const data = await readFile(backup.dataPath)
    if (data.byteLength > 49 * 1024 * 1024) {
      await reply(`Бэкап получился ${(data.byteLength / 1048576).toFixed(1)} МБ — больше лимита Telegram (50 МБ). Снимите его на сервере: pnpm db:backup`)
      return
    }
    const tables = Object.keys(backup.rowCounts).length
    const rows = Object.values(backup.rowCounts).reduce((a, b) => a + b, 0)
    await botSendDocument(bot.token, m.chat.id, { name: `db-data.ndjson.gz`, data, mime: 'application/gzip' }, `Бэкап базы ${stamp} UTC: ${tables} таблиц, ${rows} строк, ${(data.byteLength / 1048576).toFixed(1)} МБ.`)
    await botSendDocument(bot.token, m.chat.id, { name: 'manifest.json', data: await readFile(backup.manifestPath), mime: 'application/json' }, 'Манифест. Оба файла положить в одну папку и запустить: pnpm db:restore <папка>. Без истории сообщений (incoming_messages, processing_results) — воркеры соберут её заново. Файл содержит сессии и токены: не пересылайте.')
  } catch (err) {
    await reply(`Не удалось сделать бэкап: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** `/report [period] [category name]` in a private chat, or `/report все …` in a group: reports of the active categories come to this chat. */
async function allCategoriesReportCommand(bot: BotRow, m: TgMessage, rawArg: string, inReportGroup = false) {
  const topicId = m.chat.type !== 'private' && m.is_topic_message && m.message_thread_id ? m.message_thread_id : null
  const reply = (text: string) => botCall(bot.token, 'sendMessage', { chat_id: m.chat.id, text, ...(topicId ? { message_thread_id: topicId } : {}) })
  // Anyone writing in a group the bot already reports to may ask; an anonymous admin has no member record to check.
  if (!inReportGroup && !(await isReportReader(bot, m.from?.id ?? m.chat.id))) {
    await reply('Отчёты доступны участникам групп, в которые бот присылает отчёты по категориям. Вас там нет.')
    return
  }
  const arg = rawArg.replace(ALL_WORD_RE, ' ').trim()
  const [first = '', ...rest] = arg.split(/\s+/).filter(Boolean)
  const window = first ? parseWindow(first) : null
  if (/^\d/.test(first) && !window) {
    await reply(REPORT_USAGE)
    return
  }
  const nameFilter = (window || !first ? rest : [first, ...rest]).join(' ').trim().toLowerCase()
  const rows = await q<{ category_id: ID; name: string; period: 'daily' | 'weekly' | 'monthly'; agent_enabled: boolean }>(
    `select c.id as category_id, c.name, coalesce(r.period, 'daily') as period, coalesce(r.agent_enabled, false) as agent_enabled
       from categories c left join category_reports r on r.category_id = c.id
      where c.status = 'active' order by c.name`,
  )
  const picked = nameFilter ? rows.filter((r) => r.name.toLowerCase().includes(nameFilter)) : rows
  if (!picked.length) {
    await reply(nameFilter ? `Категория «${nameFilter}» не найдена среди активных.` : 'Активных категорий нет.')
    return
  }
  const tz = await workspaceTz()
  await reply(`Собираю отчёты: ${picked.length} ${picked.length === 1 ? 'категория' : 'категорий'}${window ? `, ${window.label.toLowerCase()}` : ''}…`)
  for (const r of picked) {
    try {
      await sendCategoryReport({ category_id: r.category_id, bot_id: bot.id, chat_id: String(m.chat.id), topic_id: topicId, period: r.period, agent_enabled: r.agent_enabled }, tz, window ?? undefined, { here: true })
    } catch (err) {
      await reply(`Не удалось собрать отчёт «${r.name}»: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

const VERDICTS: Record<string, boolean> = { '👍': true, '👎': false }

/** 👍/👎 an operator puts on the bot's keyword post or lead card overrides AI for that message. */
async function handleReaction(r: NonNullable<TgUpdate['message_reaction']>) {
  if (r.user?.is_bot) return
  if (!r.user && !r.actor_chat) return
  const added = r.new_reaction.filter((x) => x.type === 'emoji' && x.emoji && x.emoji in VERDICTS && !r.old_reaction.some((o) => o.emoji === x.emoji))
  const emoji = added.at(-1)?.emoji
  if (!emoji) return
  const chatId = String(r.chat.id)
  // Posts sent before bot_chat was recorded fall back to the category's current groups.
  const target = await q1<{ message_id: ID }>(
    `select coalesce(o.message_id, ap.message_id) as message_id from outgoing_messages o
     left join applications ap on ap.id = o.application_id
     left join incoming_messages m on m.id = coalesce(o.message_id, ap.message_id)
     left join categories cat on cat.id = coalesce(ap.category_id, m.category_id)
     where o.bot_message_id = $1 and o.kind in ('bot_keyword', 'bot_application')
       and (o.bot_chat = $2 or (o.bot_chat is null and $2 in (
         nullif(case when o.kind = 'bot_keyword' then cat.bot_keywords_chat else cat.bot_applications_chat end, ''), nullif(cat.bot_chat_id, ''))))
     order by o.created_at desc limit 1`,
    [r.message_id, chatId],
  )
  if (!target) {
    await logEvent({
      level: 'warning',
      type: 'operator_verdict',
      summary: `Реакция ${emoji} в группе ${r.chat.title ?? chatId} не учтена: это не пост бота с заявкой или ключевым словом`,
      details: { chatId, botMessageId: r.message_id },
    })
    return
  }
  const who = r.user ? (r.user.username ? `@${r.user.username}` : (r.user.first_name ?? String(r.user.id))) : (r.actor_chat?.title ?? 'анонимный админ')
  await applyHumanVerdict(target.message_id, VERDICTS[emoji], who)
}

async function handle(bot: BotRow, u: TgUpdate) {
  const token = bot.token
  if (u.message_reaction) {
    await handleReaction(u.message_reaction)
    return
  }
  if (u.my_chat_member) {
    const m = u.my_chat_member
    const s = m.new_chat_member
    const canPost = s.status === 'left' || s.status === 'kicked' ? false : (s.can_post_messages ?? s.can_send_messages ?? true)
    await upsertChat(bot.id, m.chat, s.status, canPost)
    const wasOut = !m.old_chat_member || ['left', 'kicked'].includes(m.old_chat_member.status)
    const promoted = m.old_chat_member?.status === 'member' && s.status === 'administrator'
    if (m.chat.type !== 'private' && canPost && (wasOut || promoted)) {
      await sendFollowingMigration(bot, m.chat, {}, (chat) => joinGreeting(chat, promoted)).catch((err) => console.error('[bot] greeting failed', err))
    }
    return
  }
  const m = u.message
  if (!m || m.chat.type === 'private') {
    const privateCmd = m ? command(m.text, bot) : null
    if (m && privateCmd?.name === 'backup') {
      await backupCommand(bot, m)
      return
    }
    if (m && (privateCmd?.name === 'report' || privateCmd?.name === 'reports')) {
      await allCategoriesReportCommand(bot, m, privateCmd.arg)
      return
    }
    if (m && /^\/(start|id)\b/.test(m.text ?? '')) {
      await botCall(token, 'sendMessage', {
        chat_id: m.chat.id,
        text: `Добавьте меня в группу, куда присылать заявки, — я сразу напишу там ID группы. ID топика покажу по команде /id внутри топика.\n\nДля отчётов по категории: в панели откройте Категория → Отчёты и нажмите «Привязать группу» — я сам пойму, какую категорию отчитывать в этой группе.\n\nОтчёты по запросу, когда нужно: /report — по всем активным категориям сюда, в личку. /report неделя, /report 3д, /report 12ч — за выбранный период. /report название — только одна категория. В привязанной группе /report работает так же. ${REPORT_USAGE}`,
      })
    }
    return
  }
  if (m.migrate_to_chat_id) {
    await upsertChat(bot.id, { ...m.chat, id: m.migrate_to_chat_id, type: 'supergroup' }, 'member', true)
    await followGroupMigration(String(m.chat.id), String(m.migrate_to_chat_id))
    return
  }
  if (m.migrate_from_chat_id) {
    await upsertChat(bot.id, m.chat, 'member', true)
    await followGroupMigration(String(m.migrate_from_chat_id), String(m.chat.id))
    return
  }
  await upsertChat(bot.id, m.chat)
  const chatId = String(m.chat.id)
  let topicName: string | null = null
  if (m.forum_topic_created) topicName = m.forum_topic_created.name
  else if (m.forum_topic_edited?.name) topicName = m.forum_topic_edited.name
  else if (m.reply_to_message?.forum_topic_created) topicName = m.reply_to_message.forum_topic_created.name
  const topicId = m.forum_topic_created || m.forum_topic_edited ? m.message_thread_id ?? m.message_id : m.is_topic_message ? m.message_thread_id : undefined
  if (topicId) await upsertTopic(chatId, topicId, topicName)
  const cmd = command(m.text, bot)
  if ((cmd?.name === 'start' || cmd?.name === 'bind') && cmd.arg) {
    await bindReportGroup(bot, m, cmd.arg.split(/\s+/)[0])
    return
  }
  if (cmd && !cmd.addressed && ['views', 'channels', 'report', 'category', 'id', 'backup'].includes(cmd.name) && (await anotherBotAnswers(bot, chatId))) return
  if (cmd?.name === 'backup') {
    await backupCommand(bot, m)
    return
  }
  if (cmd?.name === 'views' || cmd?.name === 'channels') {
    const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
    if (!settings) return
    for (const part of await (cmd.name === 'views' ? ncViewsReportParts : ncChannelsReportParts)(settings)) {
      await sendFollowingMigration(bot, m.chat, { ...replyParams(m), parse_mode: 'HTML', link_preview_options: { is_disabled: true } }, () => part)
    }
    return
  }
  if (cmd?.name === 'report') {
    const bound = (await reportsOfChat(String(m.chat.id))).length > 0
    if (bound || ALL_WORD_RE.test(cmd.arg)) {
      await allCategoriesReportCommand(bot, m, cmd.arg, bound)
      return
    }
  }
  if (cmd?.name === 'report' || cmd?.name === 'category') {
    await reportCommand(bot, m, cmd.name, cmd.arg)
    return
  }
  if (/^\/id(@\w+)?\b/i.test(m.text ?? '')) {
    await sendFollowingMigration(
      bot,
      m.chat,
      {
        ...(m.is_topic_message && m.message_thread_id ? { message_thread_id: m.message_thread_id } : {}),
        reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
      },
      (chat) => idReply({ ...m, chat }, topicName),
    )
  }
}

/**
 * Reads the bot's pending updates (short polling, no webhook needed): records groups/topics the bot is in and
 * answers /id. Safe to call from every cycle — the stored offset makes each update processed once.
 */
export async function pollBotUpdates() {
  const bots = await listBotRows()
  let total = 0
  const errors: string[] = []
  for (const bot of bots) {
    try {
      total += await pollOne(bot)
      await q('update bots set last_error = null, polled_at = now() where id = $1', [bot.id])
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await q('update bots set last_error = $2, polled_at = now() where id = $1', [bot.id, message])
      errors.push(`@${bot.username || bot.name}: ${message}`)
    }
  }
  if (errors.length) throw new Error(errors.join('; '))
  return total
}

async function pollOne(bot: BotRow) {
  await registerCommands(bot)
  let offset = Number(bot.update_offset)
  // A token that previously had a webhook never returns updates through getUpdates.
  if (offset === 0) await botCall(bot.token, 'deleteWebhook', { drop_pending_updates: false }).catch(() => undefined)
  let updates: TgUpdate[]
  try {
    updates = await botCall<TgUpdate[]>(bot.token, 'getUpdates', { offset, timeout: 0, limit: 100, allowed_updates: ['message', 'my_chat_member', 'message_reaction'] }, 10_000)
  } catch (err) {
    if (err instanceof BotApiError && err.code === 409) {
      await botCall(bot.token, 'deleteWebhook', {}).catch(() => undefined)
      return 0
    }
    throw err
  }
  for (const u of updates) {
    try {
      await handle(bot, u)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[bot] update failed', u.update_id, message)
      // Telegram will not resend it, so a lost 👍/👎 must at least be visible in the event log.
      await logEvent({
        level: 'error',
        type: 'operator_verdict',
        summary: u.message_reaction ? `Не удалось применить реакцию оператора: ${message}` : `Бот @${bot.username || bot.name}: не удалось обработать обновление — ${message}`,
        details: { updateId: u.update_id },
      }).catch(() => undefined)
    }
    offset = u.update_id + 1
    // Saved per update: a cycle cut off by the function timeout must not answer the same /report or bind twice.
    await q('update bots set update_offset = $2 where id = $1', [bot.id, offset])
  }
  return updates.length
}
