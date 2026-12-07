import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { z } from 'zod'
import { isWithinSchedule, normalizeChatActivity, normalizeSchedule } from '../category-settings'
import { q, q1 } from '../server/db'
import type { CategoryChatActivity, ID } from '../types'
import { isUkrainianPeer, isUkrainianText } from '../ukrainian'
import { sendAsAccount } from './account-report'
import { generateJson } from './ai-runner'
import { BotApiError, botSend, escapeHtml as h } from './bot'
import { botForCategory } from './bots'
import { followGroupMigration } from './group-migration'
import { errorText, floodWaitSeconds, logEvent, telegramErrorCode } from './events'
import { type ClientProvider, inputPeerFor } from './tg-client'

/** A spammer that answers too often looks like a bot; two replies per category per cycle is plenty at a one-minute tick. */
const POSTS_PER_CATEGORY_PER_RUN = 2
const CHATS_TRIED_PER_ACCOUNT = 3
const HISTORY_LIMIT = 30
const CONTEXT_LINES = 20
const MIN_TEXT = 12
/** After a skip the chat is quiet or off-topic; looking again sooner only burns AI calls. */
const SKIP_COOLDOWN_MIN = 45
/** Write bans and restrictions rarely lift within hours. */
const FAIL_COOLDOWN_MIN = 360
const BLOCKING_CODES = new Set(['CHAT_WRITE_FORBIDDEN', 'USER_BANNED_IN_CHANNEL', 'CHAT_RESTRICTED', 'CHAT_SEND_PLAIN_FORBIDDEN', 'CHANNEL_PRIVATE', 'CHAT_ADMIN_REQUIRED'])

export const chatActivitySchema = z.object({
  action: z.enum(['reply', 'skip']).describe('reply — ответить на одно сообщение; skip — в чате нет подходящего обсуждения'),
  messageId: z.number().describe('id сообщения из блока «Можно ответить», на которое отвечаешь; 0 для skip'),
  text: z.string().describe('Текст реплики; пусто для skip'),
  reason: z.string().describe('Коротко: почему выбрано это сообщение или почему пропуск'),
})

export const CHAT_ACTIVITY_RULES = `Ты — обычный участник Telegram-чата. Твоя задача — естественно участвовать в живых обсуждениях, чтобы аккаунт выглядел настоящим человеком и вызывал доверие у участников.

Как выбирать:
- Выбери ОДНО сообщение из блока «Можно ответить», на которое живой человек действительно ответил бы: вопрос, просьба совета, личная история, мнение, новость, которую обсуждают.
- Не отвечай на рекламу, «работу» и заработок, мутные предложения («есть дельце», «дам 4000», «пиши в лс»), знакомства, реквизиты и сборы с номерами карт, сообщения ботов, ссоры и оскорбления.
- Объявления о разовой работе и подработке за деньги — разгрузка, шабашка, «нужны люди на 3 часа», «помочь за 5000», «оплата на месте», «кто свободен — пишите» — ВСЕГДА пропускай. Так вербуют дропов и курьеров для мошенников. Никогда не откликайся, не предлагай помощь и не задавай уточняющих вопросов (адрес, время, оплата) к таким объявлениям, даже если это похоже на волонтёрскую помощь. Слово «работа» в настройке роли означает только болтовню о работе, а не отклики на вакансии.
- Обычная болтовня, приветствия, бытовые вопросы, новости и чьи-то переживания — подходят: живые участники отвечают на такое постоянно.
- Спам и мошенничество («темка», «схема», лёгкий заработ, крипта, «пиши в лс», текст с латинскими буквами вперемешку с русскими) — просто пропускай. Не отвечай на них даже чтобы предупредить о разводе: живой человек такое молча игнорирует.
- Не отвечай на вбросы и провокации: обвинения командиров и офицеров, «сливы», слухи о предательстве и продаже данных, призывы к недоверию армии. Это информационные атаки, любой ответ их разгоняет.
- Никогда не спрашивай и не обсуждай расположение, позиции, подразделения, перемещения, графики, безопасность и проверки в войсках.
- skip — если ВСЕ сообщения из блока «Можно ответить» — спам, реклама, провокация или конфликт.

Как писать:
- 1–2 коротких предложения, до 200 символов, разговорно, как пишут в этом чате.
- Без ссылок, @упоминаний, хештегов, рекламы и призывов переводить деньги. Максимум один смайлик, лучше без них.
- Не выдумывай конкретные цифры, даты, суммы и факты, которых не можешь знать. Если не уверен — поддержи или задай уточняющий вопрос.
- Не представляйся, не говори, что ты бот или ИИ, не повторяй чужие фразы и свои прошлые реплики.
- Без политических споров, лозунгов и агрессии.`

interface ActivityCategory {
  id: ID
  name: string
  description: string
  activity: CategoryChatActivity
  schedule: unknown
  model: string
  test_mode: boolean
  test_chat: string
  bot_id: ID | null
}

interface Spammer {
  account_id: ID
  display_name: string
  username: string | null
}

interface ChatRow {
  telegram_id: string
  access_hash: string | null
  title: string
  username?: string | null
}

/** Marks a chat as Ukrainian for good: candidateChats never offers it to a chatter again. */
const UKRAINIAN_CHAT_NOTE = 'Украинский чат — сюда не пишем'

interface Line {
  id: number
  author: string
  text: string
  date: number
  ours: boolean
  replyTo: number | null
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

async function loadCategories() {
  const rows = await q<Record<string, unknown>>(
    `select id, name, description, chat_activity, schedule, coalesce(nullif(spammer_reply_model, ''), reply_model, '') as model,
            reply_test_mode, coalesce(reply_test_chat, '') as reply_test_chat, bot_id
     from categories where status = 'active' and chat_activity->>'enabled' = 'true'`,
  )
  return rows.map<ActivityCategory>((r) => ({
    id: r.id as ID,
    name: String(r.name ?? ''),
    description: String(r.description ?? ''),
    activity: normalizeChatActivity(r.chat_activity),
    schedule: r.schedule,
    model: String(r.model ?? ''),
    test_mode: !!r.reply_test_mode,
    test_chat: String(r.reply_test_chat ?? ''),
    bot_id: (r.bot_id as ID | null) ?? null,
  }))
}

/** HTML report: the spammer's name links to the account, so the operator opens it in one tap. */
export function reportText(p: { name: string; username?: string | null; testMode: boolean; chatTitle: string; chatTelegramId: string; author: string; original: string; message: string; sentId: number | null; scenario?: string }) {
  const link = p.sentId && p.chatTelegramId.startsWith('-100') ? `https://t.me/c/${p.chatTelegramId.slice(4)}/${p.sentId}` : ''
  const handle = p.username?.trim().replace(/^@/, '')
  const name = handle ? `<b>${h(p.name)}</b> (<a href="https://t.me/${h(handle)}">@${h(handle)}</a>)` : `<b>${h(p.name)}</b>`
  return [
    '<b>Я чаттер</b>',
    `💬 ${name} ${p.testMode ? 'подготовил(а) ответ (тест, в чат не отправлено)' : 'ответил(а)'} в чате «${h(p.chatTitle)}»`,
    ...(p.scenario ? [`<b>Сценарий:</b> ${h(p.scenario)}`] : []),
    '',
    `<b>Сообщение (${h(p.author)}):</b>`,
    `<blockquote>${h(clip(p.original, 600))}</blockquote>`,
    '<b>Текст ответа:</b>',
    `<blockquote>${h(p.message)}</blockquote>`,
    ...(link && !p.testMode ? [`<a href="${h(link)}">Открыть сообщение</a>`] : []),
  ].join('\n')
}

/** The operator reads what the spammers write in a Telegram group; a failed report must never undo a line already sent. */
async function reportToGroup(client: TelegramClient, c: ActivityCategory, s: Spammer, chat: ChatRow, target: Line, message: string, sentId: number | null) {
  const groupId = c.activity.reportChatId
  if (!groupId) return
  try {
    const bot = await botForCategory(c.bot_id)
    const text = reportText({ name: s.display_name, username: s.username, testMode: c.test_mode, chatTitle: chat.title, chatTelegramId: chat.telegram_id, author: target.author, original: target.text, message, sentId, scenario: c.name })
    // The chatter reports its own line; the bot steps in only when the account cannot post into the group.
    try {
      return await sendAsAccount(client, s.account_id, groupId, text, bot.token)
    } catch (err) {
      console.error(`[chat-activity] отчёт от аккаунта ${s.display_name}:`, errorText(err))
    }
    try {
      await botSend(bot.token, { chatId: groupId, topicId: null }, text, [], { html: true })
    } catch (err) {
      // A basic group that became a supergroup gets a new ID; the old one fails for good, so follow it and save the new one.
      if (!(err instanceof BotApiError) || !err.migrateTo) throw err
      const newId = String(err.migrateTo)
      await botSend(bot.token, { chatId: newId, topicId: null }, text, [], { html: true })
      await followGroupMigration(groupId, newId)
    }
  } catch (err) {
    await logEvent({
      level: 'warning',
      type: 'chat_activity_error',
      accountId: s.account_id,
      categoryId: c.id,
      summary: `Отчёт о реплике не доставлен в группу ${groupId}: ${errorText(err)}`,
    }).catch(() => {})
  }
}

/** Spammers whose daily budget and pause allow another line, least recently active first. */
async function readySpammers(c: ActivityCategory) {
  return q<Spammer>(
    `select ca.account_id, a.display_name, a.username
     from category_accounts ca join telegram_accounts a on a.id = ca.account_id
     where ca.category_id = $1 and ca.role = 'spammer' and a.status = 'active' and a.session_encrypted is not null
       and (select count(*) from chat_activity_posts p where p.account_id = ca.account_id and p.status = 'sent' and p.created_at > now() - interval '24 hours') < $2
       and not exists (select 1 from chat_activity_posts p where p.account_id = ca.account_id and p.status = 'sent' and p.created_at > now() - make_interval(mins => $3::int))
     order by (select max(p.created_at) from chat_activity_posts p where p.account_id = ca.account_id) nulls first, random()`,
    [c.id, c.activity.perAccountPerDay, c.activity.accountGapMinutes],
  )
}

/**
 * Supergroups only: reply quotes need shared message ids. The pause and daily cap count every category, so two
 * categories sharing a chat never double the noise there.
 */
async function candidateChats(c: ActivityCategory, accountId: ID) {
  return q<ChatRow>(
    `select s.telegram_id, s.access_hash, coalesce(s.title, '') as title, s.username
     from telegram_chats s
     where s.account_id = $1 and s.status in ('active', 'stopped') and s.telegram_id like '-100%' and s.type = 'supergroup'
       and not exists (select 1 from chat_activity_posts u where u.chat_telegram_id = s.telegram_id and u.note = $9)
       and (case when cardinality($3::text[]) > 0 then s.telegram_id = any($3::text[])
                 else s.telegram_id in (select tc.telegram_id from telegram_chats tc where tc.category_id = $2 and tc.status <> 'unavailable') end)
       and not exists (
         select 1 from chat_activity_posts p where p.chat_telegram_id = s.telegram_id
           and p.created_at > now() - make_interval(mins => case p.status when 'sent' then $4::int when 'failed' then $6::int else $7::int end)
           and (p.status = 'sent' or p.account_id = $1))
       and (select count(*) from chat_activity_posts p where p.chat_telegram_id = s.telegram_id and p.status = 'sent' and p.created_at > now() - interval '24 hours') < $5
     order by random() limit $8`,
    [accountId, c.id, c.activity.chatIds, c.activity.chatGapMinutes, c.activity.perChatPerDay, FAIL_COOLDOWN_MIN, SKIP_COOLDOWN_MIN, CHATS_TRIED_PER_ACCOUNT, UKRAINIAN_CHAT_NOTE],
  )
}

function senderName(m: Api.Message) {
  const s = m.sender as { firstName?: string | null; lastName?: string | null; title?: string | null; username?: string | null } | undefined
  const name = [s?.firstName, s?.lastName].filter(Boolean).join(' ') || s?.title || s?.username || ''
  return oneLine(name).slice(0, 40) || 'Участник'
}

async function readChat(client: TelegramClient, chat: ChatRow, ownIds: Set<string>): Promise<Line[]> {
  const messages = await client.getMessages(inputPeerFor(chat), { limit: HISTORY_LIMIT })
  const lines: Line[] = []
  for (const m of messages) {
    if (!(m instanceof Api.Message) || !m.message?.trim()) continue
    const senderId = m.senderId?.toString() ?? ''
    lines.push({
      id: m.id,
      author: senderName(m),
      text: oneLine(m.message),
      date: m.date,
      ours: !!m.out || ownIds.has(senderId),
      replyTo: m.replyTo?.replyToMsgId ?? null,
    })
  }
  return lines.sort((a, b) => a.id - b.id)
}

function isReplyable(l: Line, freshMinutes: number) {
  if (l.ours || l.text.length < MIN_TEXT) return false
  if (Date.now() / 1000 - l.date > freshMinutes * 60) return false
  // Fundraisers with card numbers and link drops are exactly what the rules tell the model to skip; filtering here saves a call.
  if (/(https?:\/\/|t\.me\/|\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b)/i.test(l.text)) return false
  return !isJunk(l.text)
}

/** Scammers swap Cyrillic letters for look-alike Latin ones to dodge filters; real people almost never mix them in one word. */
const MIXED_SCRIPT_WORD = /[а-яё][a-z]|[a-z][а-яё]/i
const SCAM_RE = /(т[еe]м(к|очк)|сх[еe]м|заработ|подработ|пассивн\w* доход|инвест|крипт|usdt|казино|в\s*л(с|ичк)|пиши(те)?\s+(мне|в)|удал[её]нк)/i
/** Leaks, accusations and talk of positions are information attacks; a reply only spreads them. */
const PROVOCATION_RE = /(слив|привязк|координат|\bкп\b|\bпвд\b|ротаци|график\w* смен|предател|измен[аыу]|продают? данн|за крипт|комдив|розовые очки)/i

/**
 * Paid one-off gigs («разгрузка, оплата сразу», «шабашка 6000руб», «переведу 5000 за услугу») are how drops get recruited;
 * a spammer volunteering for them looks like a mule and can be pulled into a scam.
 */
const JOB_OFFER_RE =
  /(шабашк|оплат[аау]\s|оплата$|рассчита(юсь|емся)|расч[её]т\s+(на месте|сразу)|переведу\s*\d|за\s+(услугу|партию|смену|час|день)\b|\d[\d\s.,]*\s*(руб|р\.|₽|тыс|т\.р|к\b|\$|долл|usd)|требу(ется|ются)\s|необходим[аы]?\s+(человек|люди|помощник|специалист)|нужн[ыао]?\s+(\d+\s*[-–]?\s*\d*\s*)?(люди|человек|помощник|грузчик|рабоч)|возьму\s+\d+\s*(человек|чел)|ищ(у|ем)\s+(\d+\s*)?(человек|людей|помощник|грузчик|рабоч|исполнител)|кто\s+свобод|есть\s+(небольшое\s+)?задани|вакан|грузчик)/i

export function isJobOffer(text: string) {
  return JOB_OFFER_RE.test(text)
}

export function isJunk(text: string) {
  if (text.split(/\s+/).some((w) => MIXED_SCRIPT_WORD.test(w.replace(/[^a-zа-яё]/gi, '')))) return true
  return SCAM_RE.test(text) || PROVOCATION_RE.test(text) || isJobOffer(text)
}

/** A line that warns about a scam means the model answered spam it should have ignored. */
const WARNING_REPLY_RE = /(развод|мошенн|не ведитесь|не переводите|спам|реклам)/i

async function record(
  c: ActivityCategory,
  accountId: ID,
  chat: ChatRow,
  status: 'sent' | 'skipped' | 'failed',
  extra: { replyTo?: Line | null; text?: string | null; note?: string | null } = {},
) {
  await q(
    `insert into chat_activity_posts (category_id, account_id, chat_telegram_id, chat_title, status, reply_to_message_id, reply_to_text, reply_to_author, text, note, test_mode)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      c.id,
      accountId,
      chat.telegram_id,
      chat.title,
      status,
      extra.replyTo?.id ?? null,
      extra.replyTo ? clip(extra.replyTo.text, 1000) : null,
      extra.replyTo?.author ?? null,
      extra.text ?? null,
      extra.note ? clip(extra.note, 500) : null,
      status === 'sent' && c.test_mode,
    ],
  )
}

export async function writeChatLine(c: Pick<ActivityCategory, 'id' | 'name' | 'description' | 'activity' | 'model'>, chatTitle: string, accountName: string, lines: Line[], replyable: Line[], ownRecent: string[]) {
  const fmt = (l: Line) => `[${l.id}] ${l.ours ? 'Ты' : l.author}${l.replyTo ? ` (ответ на ${l.replyTo})` : ''}: ${clip(l.text, 400)}`
  return generateJson(chatActivitySchema, {
    stage: 'chat_activity',
    categoryId: c.id,
    model: c.activity.model || c.model,
    temperature: 0.8,
    instructions: `${CHAT_ACTIVITY_RULES}

Твоё имя в Telegram: «${accountName}» — пиши в соответствующем роде.
Тема проекта: «${c.name}»${c.description ? ` — ${clip(oneLine(c.description), 400)}` : ''}

Твоя роль и манера (настройка категории):
${c.activity.prompt.trim()}`,
    prompt: [
      `Чат: «${chatTitle}»`,
      '',
      'Последние сообщения (снизу — самые новые):',
      ...lines.slice(-CONTEXT_LINES).map(fmt),
      '',
      'Можно ответить (выбери не больше одного):',
      ...replyable.map(fmt),
      ...(ownRecent.length ? ['', 'Твои недавние реплики в других чатах — не повторяйся:', ...ownRecent.map((t) => `— ${clip(t, 200)}`)] : []),
    ].join('\n'),
  })
}

async function testGroupPeer(client: TelegramClient, accountId: ID, chatId: string) {
  const own = await q1<{ telegram_id: string; access_hash: string | null }>(
    `select telegram_id, access_hash from telegram_chats where account_id = $1 and telegram_id = $2 order by (status = 'active') desc limit 1`,
    [accountId, chatId],
  )
  if (own) return inputPeerFor(own)
  await client.getDialogs({ limit: 500 }).catch(() => [])
  return client.getInputEntity(bigInt(chatId))
}

/** Returns true when a line was sent (or shown in the test group), false when the chat was skipped. */
async function engage(provider: ClientProvider, c: ActivityCategory, s: Spammer, chat: ChatRow, ownIds: Set<string>) {
  if (isUkrainianPeer(chat.title, chat.username)) {
    await record(c, s.account_id, chat, 'failed', { note: UKRAINIAN_CHAT_NOTE })
    return false
  }
  const { client } = await provider(s.account_id)
  const lines = await readChat(client, chat, ownIds)
  const ukrainian = lines.filter((l) => !l.ours && isUkrainianText(l.text)).length
  if (ukrainian >= 3 || (lines.length > 0 && ukrainian / lines.length >= 0.2)) {
    await record(c, s.account_id, chat, 'failed', { note: UKRAINIAN_CHAT_NOTE })
    return false
  }
  const answered = new Set(
    (await q<{ id: string }>(`select reply_to_message_id::text as id from chat_activity_posts where chat_telegram_id = $1 and reply_to_message_id is not null and created_at > now() - interval '3 days'`, [chat.telegram_id])).map((r) => Number(r.id)),
  )
  const replyable = lines.filter((l) => isReplyable(l, c.activity.freshMinutes) && !answered.has(l.id)).slice(-12)
  if (!replyable.length) {
    await record(c, s.account_id, chat, 'skipped', { note: 'Нет свежих сообщений, на которые можно ответить' })
    return false
  }
  const ownRecent = (
    await q<{ text: string }>(`select text from chat_activity_posts where account_id = $1 and status = 'sent' and text is not null order by created_at desc limit 5`, [s.account_id])
  ).map((r) => r.text)

  const out = await writeChatLine(c, chat.title, s.display_name, lines, replyable, ownRecent)
  const target = replyable.find((l) => l.id === out.messageId)
  const text = out.text.trim().replace(/^["«]|["»]$/g, '').trim()
  if (out.action === 'skip' || !target || !text) {
    await record(c, s.account_id, chat, 'skipped', { note: out.reason || 'Нейросеть не нашла подходящего обсуждения' })
    return false
  }
  if (WARNING_REPLY_RE.test(text) || isJunk(target.text)) {
    await record(c, s.account_id, chat, 'skipped', { replyTo: target, text, note: 'Ответ на спам или провокацию — не отправлен' })
    return false
  }
  if (/(https?:\/\/|t\.me\/|@[a-z0-9_]{4,})/i.test(text)) {
    await record(c, s.account_id, chat, 'skipped', { replyTo: target, text, note: 'Реплика со ссылкой или упоминанием — не отправлена' })
    return false
  }
  const message = clip(text, 600)
  let sentId: number | null = null

  if (c.test_mode && c.test_chat) {
    const peer = await testGroupPeer(client, s.account_id, c.test_chat)
    await client.sendMessage(peer, {
      message: [`💬 ${s.display_name} · общение в чате «${chat.title}» — тестовый режим, в чат не отправлено`, '', `${target.author}: ${clip(target.text, 800)}`, '', `Ответ: ${message}`].join('\n'),
      linkPreview: false,
    })
  } else {
    const sentMessage = await client.sendMessage(inputPeerFor(chat), { message, replyTo: target.id })
    sentId = sentMessage?.id ?? null
  }
  await record(c, s.account_id, chat, 'sent', { replyTo: target, text: message, note: out.reason })
  await reportToGroup(client, c, s, chat, target, message, sentId)
  await logEvent({
    level: 'info',
    type: 'chat_activity_sent',
    accountId: s.account_id,
    categoryId: c.id,
    summary: `${s.display_name} ${c.test_mode ? 'подготовил реплику (тест)' : 'ответил'} в «${chat.title}»: ${clip(message, 120)}`,
  })
  return true
}

/** Without a category schedule, chatter at night is the clearest bot tell; replies to leads are not affected. */
function isQuietHour(timeZone: string) {
  let hour: number
  try {
    hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()))
  } catch {
    hour = new Date().getUTCHours() + 3
  }
  return hour >= 23 || hour < 8
}

export async function runChatActivity(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  let sent = 0
  const categories = await loadCategories()
  if (!categories.length) return { sent, errors }
  const tz = (await q1<{ tz: string | null }>(`select data->>'timezone' as tz from app_settings where id = 1`).catch(() => null))?.tz || 'Europe/Moscow'
  const ownIds = new Set((await q<{ telegram_id: string }>(`select telegram_id from telegram_accounts where telegram_id is not null`)).map((r) => r.telegram_id))

  for (const c of categories) {
    if (Date.now() > opts.deadline) break
    const schedule = normalizeSchedule(c.schedule)
    if (schedule.enabled ? !isWithinSchedule(schedule, tz) : isQuietHour(tz)) continue
    if (!c.activity.prompt.trim()) continue
    let posted = 0
    for (const s of await readySpammers(c)) {
      if (posted >= POSTS_PER_CATEGORY_PER_RUN || Date.now() > opts.deadline) break
      for (const chat of await candidateChats(c, s.account_id)) {
        if (Date.now() > opts.deadline) break
        try {
          if (await engage(provider, c, s, chat, ownIds)) {
            posted++
            sent++
            break
          }
        } catch (err) {
          const code = telegramErrorCode(err)
          const wait = floodWaitSeconds(err)
          const blocked = !!code && BLOCKING_CODES.has(code)
          await record(c, s.account_id, chat, wait !== null || blocked ? 'failed' : 'skipped', { note: errorText(err) }).catch(() => {})
          await logEvent({
            level: 'warning',
            type: 'chat_activity_error',
            accountId: s.account_id,
            categoryId: c.id,
            summary: `${s.display_name} не смог написать в «${chat.title}»: ${errorText(err)}${blocked ? ' — чат на паузе 6 ч' : ''}`,
          })
          errors.push(`Общение в чатах: ${errorText(err)}`)
          // A flood wait covers the whole account; trying its other chats now only extends the ban.
          if (wait !== null) break
        }
      }
    }
  }
  return { sent, errors }
}
