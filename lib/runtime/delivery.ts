import bigInt from 'big-integer'
import { Api } from 'telegram'
import { q, q1 } from '../server/db'
import type { Ai1Result, CategoryReplyRules, FilterMatch, ID } from '../types'
import { checkReply, writeReply } from './ai-runner'
import { BotApiError, botCall, botReact, botSend } from './bot'
import { botForCategory } from './bots'
import { followGroupMigration } from './group-migration'
import { errorText, floodWaitSeconds, logEvent, sleep, telegramErrorCode } from './events'
import { type ClientProvider, inputPeerFor } from './tg-client'
import { isWithinSchedule, nextScheduleOpening, normalizeReplyRules, normalizeSchedule } from '../category-settings'
import { sendSpamRedirect } from './redirect'
import { sendDialogReply } from './dialog'
import { normalizeThread } from '../pipeline/thread'

const MAX_ATTEMPTS = 3

type Kind = 'notify' | 'reply' | 'bot_keyword' | 'bot_application' | 'bot_dialog' | 'bot_reaction' | 'bot_edit' | 'dialog_reply' | 'bot_dialog_event' | 'spam_redirect'

/** Messages an account writes to a person: they wait for the category's working hours. */
const SCHEDULED_KINDS = new Set<Kind>(['reply', 'dialog_reply', 'spam_redirect'])

/** The row cannot be sent yet (it depends on another delivery); retried later without spending an attempt. */
class DeferDelivery extends Error {}

/** The row waits until `at` (a limit resets) without spending an attempt. */
export class DeferUntil extends Error {
  constructor(
    message: string,
    readonly at: Date,
  ) {
    super(message)
  }
}

/** A deliberate refusal to send (e.g. the category's check rejected the text); never retried. */
export class FinalDeliveryError extends Error {}

const VERDICT_EMOJI = { application: '👍', ai1_rejected: '👎' } as const

export interface OutboxRow {
  id: ID
  kind: Kind
  attempts: number
  body: string | null
  application_id: ID | null
  destination: 'private' | 'chat' | null
  message_id: ID
  text: string
  telegram_message_id: string
  author_name: string
  author_username: string | null
  author_telegram_id: string | null
  author_access_hash: string | null
  account_id: ID
  account_name: string
  src_chat_id: ID
  src_telegram_id: string
  src_access_hash: string | null
  src_title: string
  src_username: string | null
  category_id: ID | null
  category_name: string | null
  reply_mode: 'template' | 'ai' | null
  reply_template: string | null
  reply_prompt: string | null
  reply_model: string | null
  notify_account_id: ID | null
  notify_telegram_id: string | null
  notify_access_hash: string | null
  bot_id: ID | null
  sender_account_id: ID | null
  /** Account that actually sent the reply (sender/spammer of the category or the parser itself). */
  actor_id?: ID
  bot_chat_id: string | null
  bot_keywords_topic: number | null
  bot_applications_topic: number | null
  bot_replies_topic: number | null
  bot_keywords_chat: string | null
  bot_applications_chat: string | null
  bot_replies_chat: string | null
  bot_send_replies: boolean | null
  reply_test_mode: boolean | null
  reply_test_chat: string | null
  ai1: Ai1Result | null
  filter_matches: FilterMatch[] | null
  dialog_direction: 'in' | 'out' | null
  dialog_text: string | null
  dialog_first: boolean | null
  dialog_kind: 'private' | 'chat' | null
  dialog_message_id: string | null
  card_status: string | null
  card_message_id: string | null
  outcome: string | null
  keyword_status: string | null
  keyword_bot_message_id: string | null
  conversation_message_id: ID | null
  schedule: unknown
  reply_rules: unknown
  /** Frozen message context (see message-thread). */
  thread?: unknown
}

const LOAD = `
  select o.id, o.kind, o.attempts, o.body, o.conversation_message_id, cat.schedule, cat.reply_rules, ap.id as application_id, ap.destination,
    m.id as message_id, m.text, m.telegram_message_id::text, m.author_name, m.author_username, m.author_telegram_id, m.author_access_hash,
    m.account_id, acc.display_name as account_name, m.thread,
    src.id as src_chat_id, src.telegram_id as src_telegram_id, src.access_hash as src_access_hash, src.title as src_title, src.username as src_username,
    cat.id as category_id, cat.name as category_name,
    case when ap.destination = 'chat' then cat.spammer_reply_mode else cat.reply_mode end as reply_mode,
    case when ap.destination = 'chat' then cat.spammer_reply_template else cat.reply_template end as reply_template,
    case when ap.destination = 'chat' then cat.spammer_reply_prompt else cat.reply_prompt end as reply_prompt,
    case when ap.destination = 'chat' then cat.spammer_reply_model else cat.reply_model end as reply_model,
    nc.account_id as notify_account_id, nc.telegram_id as notify_telegram_id, nc.access_hash as notify_access_hash,
    cat.bot_id, o.sender_account_id, cat.bot_chat_id, cat.bot_keywords_topic, cat.bot_applications_topic, cat.bot_replies_topic, cat.bot_send_replies,
    cat.bot_keywords_chat, cat.bot_applications_chat, cat.bot_replies_chat, cat.reply_test_mode, cat.reply_test_chat,
    r.ai1, r.filter_matches, r.outcome,
    kw.status as keyword_status, kw.bot_message_id::text as keyword_bot_message_id,
    cm.direction as dialog_direction, cm.text as dialog_text, cv.kind as dialog_kind, cm.telegram_message_id::text as dialog_message_id,
    card.status as card_status, card.bot_message_id::text as card_message_id,
    (cm.id is not null and not exists (select 1 from conversation_messages p where p.conversation_id = cm.conversation_id and p.created_at < cm.created_at)) as dialog_first
  from outgoing_messages o
  left join applications ap on ap.id = o.application_id
  left join outgoing_messages card on card.application_id = ap.id and card.kind = 'bot_application'
  join incoming_messages m on m.id = coalesce(ap.message_id, o.message_id)
  join telegram_accounts acc on acc.id = m.account_id
  join telegram_chats src on src.id = m.chat_id
  left join categories cat on cat.id = coalesce(ap.category_id, m.category_id)
  left join telegram_chats nc on nc.id = cat.notify_chat_id
  left join processing_results r on r.message_id = m.id
  left join conversation_messages cm on cm.id = o.conversation_message_id
  left join conversations cv on cv.id = cm.conversation_id
  left join outgoing_messages kw on kw.message_id = m.id and kw.kind = 'bot_keyword'
  where o.id = $1`

export function messageLink(r: Pick<OutboxRow, 'src_username' | 'src_telegram_id' | 'telegram_message_id'>) {
  if (r.src_username) return `https://t.me/${r.src_username}/${r.telegram_message_id}`
  if (r.src_telegram_id.startsWith('-100')) return `https://t.me/c/${r.src_telegram_id.slice(4)}/${r.telegram_message_id}`
  return null
}

export function fillReply(template: string, r: Pick<OutboxRow, 'author_name' | 'category_name' | 'src_title'>) {
  const firstName = r.author_name.split(/\s+/)[0] ?? ''
  return template
    .replaceAll('{name}', r.author_name)
    .replaceAll('{first_name}', firstName)
    .replaceAll('{category}', r.category_name ?? '')
    .replaceAll('{chat}', r.src_title)
    .trim()
}

const clip = (text: string, max = 3000) => (text.length > max ? `${text.slice(0, max)}…` : text)

function authorLine(r: OutboxRow) {
  if (r.author_username) return `${r.author_name} (@${r.author_username})`
  if (r.author_telegram_id) return `${r.author_name} (id ${r.author_telegram_id})`
  return r.author_name
}

/** Lead card format agreed with the operator: who wrote, where (message link), and the original text. */
function leadText(r: OutboxRow) {
  const link = messageLink(r)
  return [
    `userid: ${r.author_telegram_id ?? '—'}`,
    `username: ${r.author_username ? `@${r.author_username}` : '—'}`,
    `Канал: ${link ? link.replace(/^https:\/\//, '') : r.src_title}`,
    '',
    'Текст сообщения:',
    clip(r.text),
  ].join('\n')
}

/** Link to the account's own reply in the source chat, so the operator can open it in context. */
function sentReplyLink(r: OutboxRow) {
  if (r.dialog_kind !== 'chat' || !r.dialog_message_id || !sharedMessageIds(r.src_telegram_id)) return null
  return messageLink({ src_username: r.src_username, src_telegram_id: r.src_telegram_id, telegram_message_id: r.dialog_message_id })
}

/** `threaded`: the message quotes the lead card, so the lead details would only repeat it. */
function dialogText(r: OutboxRow, actorName: string, threaded: boolean) {
  const body = clip(r.dialog_text ?? '', 3500)
  if (r.dialog_direction === 'in') return `${authorLine(r)} ответил(а):\n\n${body}`
  const header =
    r.dialog_first && !threaded
      ? [`Ответ на заявку · ${r.category_name ?? 'без категории'}`, `Чат: ${r.src_title}`, `Автор: ${authorLine(r)}`, `Исходное сообщение: ${clip(r.text, 500)}`, ''].join('\n')
      : ''
  const where = r.dialog_kind === 'chat' ? `в чат «${r.src_title}»` : `в ЛС ${authorLine(r)}`
  const link = sentReplyLink(r)
  return `${header}${actorName} ответил(а) ${where}:\n\n${body}${link ? `\n\nСообщение в чате: ${link.replace(/^https:\/\//, '')}` : ''}`
}

/** Replies are posted as a reply to the lead card when both land in the same group and topic. */
function cardThread(r: OutboxRow) {
  if (!r.card_status || r.card_status === 'failed') return { replyTo: null, wait: false }
  const replies = botTarget(r, 'replies')
  const cardsChat = r.bot_applications_chat || r.bot_chat_id
  if (!cardsChat) return { replyTo: null, wait: false }
  const cards = botTarget(r, 'applications')
  if (replies.chatId !== cards.chatId || (replies.topicId ?? null) !== (cards.topicId ?? null)) return { replyTo: null, wait: false }
  if (r.card_status !== 'sent') return { replyTo: null, wait: true }
  return { replyTo: r.card_message_id ? Number(r.card_message_id) : null, wait: false }
}

async function dialogActorName(r: OutboxRow) {
  if (r.dialog_direction !== 'out' || !r.application_id) return r.account_name
  const row = await q1<{ display_name: string }>(
    `select acc.display_name from conversations cv join telegram_accounts acc on acc.id = cv.account_id where cv.application_id = $1`,
    [r.application_id],
  )
  return row?.display_name ?? r.account_name
}

/** The failed message is retried only if some setting actually pointed at the old group ID. */
async function followMigratedGroup(oldId: string, newId: string) {
  return (await followGroupMigration(oldId, newId)) > 0
}

function botTarget(r: OutboxRow, stream: 'keywords' | 'applications' | 'replies') {
  const own = { keywords: r.bot_keywords_chat, applications: r.bot_applications_chat, replies: r.bot_replies_chat }[stream]
  const chatId = own || r.bot_chat_id
  if (!chatId) throw new BotApiError('В категории не указан ID группы для бота', 0, null)
  const topicId = { keywords: r.bot_keywords_topic, applications: r.bot_applications_topic, replies: r.bot_replies_topic }[stream]
  return { chatId, topicId }
}

/** Reply text is produced once and stored, so retries resend exactly the same message. */
async function replyBody(row: OutboxRow) {
  if (row.body) return row.body
  const rules = normalizeReplyRules(row.reply_rules)
  const destination = row.destination ?? 'private'
  let text: string
  if (row.reply_mode === 'ai') {
    const prompt = row.reply_prompt
    if (!prompt?.trim()) throw new Error('В категории не задан промпт для ответа')
    const write = (feedback?: string) =>
      writeReply({
        prompt,
        model: row.reply_model ?? '',
        fallbackModels: rules.fallbackModels,
        message: row.text,
        authorName: row.author_name,
        chatTitle: row.src_title,
        categoryName: row.category_name ?? '',
        destination,
        thread: normalizeThread(row.thread),
        feedback,
      })
    text = await write()
    text = await passReplyCheck(rules, row.category_id, row.text, destination, text, write)
  } else {
    text = fillReply(row.reply_template ?? '', row)
  }
  if (!text) throw new Error('Шаблон ответа категории пуст')
  await q('update outgoing_messages set body = $2 where id = $1', [row.id, text])
  return text
}

/**
 * Runs the category's check prompt for the role (sender — DM, spammer — chat). A failed draft is rewritten once with
 * the reviewer's remark when the category allows it; a second failure means the reply is not sent at all.
 */
export async function passReplyCheck(
  rules: CategoryReplyRules,
  categoryId: ID | null,
  message: string,
  destination: 'private' | 'chat',
  draft: string,
  rewrite: (feedback: string) => Promise<string>,
) {
  const prompt = destination === 'chat' ? rules.spammerCheckPrompt : rules.senderCheckPrompt
  if (!prompt.trim()) return draft
  const check = (reply: string) => checkReply({ prompt, model: rules.checkModel, fallbackModels: rules.fallbackModels, categoryId, message, reply, destination })
  let verdict = await check(draft)
  if (verdict.pass) return draft
  if (rules.onCheckFail === 'regenerate') {
    const second = await rewrite(verdict.reason || 'не соответствует критериям проверки')
    verdict = await check(second)
    if (verdict.pass) return second
  }
  throw new FinalDeliveryError(`Проверка ответа ${destination === 'chat' ? 'чаттера' : 'сендера'} не пройдена${verdict.reason ? `: ${verdict.reason}` : ''} — ответ не отправлен`)
}

/** Sent first replies in the last 24 hours vs the category limit; returns when the oldest one ages out. */
async function dailyLimitWait(row: OutboxRow) {
  const limit = normalizeReplyRules(row.reply_rules).dailyReplyLimit
  if (!limit || !row.category_id) return null
  const r = await q1<{ sent: number; oldest: string | null }>(
    `select count(*)::int as sent, min(o.sent_at) as oldest from outgoing_messages o
     join applications ap on ap.id = o.application_id
     where ap.category_id = $1 and o.kind in ('reply', 'spam_redirect') and o.status = 'sent' and o.sent_at > now() - interval '24 hours'`,
    [row.category_id],
  )
  if (!r || r.sent < limit || !r.oldest) return null
  return new Date(new Date(r.oldest).getTime() + 24 * 3600_000 + 60_000)
}

/** Starts tracking the dialog and mirrors the first reply into the "replies" topic. */
async function recordConversation(
  row: OutboxRow,
  accountId: ID,
  text: string,
  sentId: number | null,
  peer: { telegramId: string; accessHash: string | null } | null,
) {
  if (!row.application_id) return
  const conv = await q1<{ id: ID }>(
    `insert into conversations (application_id, account_id, kind, peer_telegram_id, peer_access_hash, last_message_id, chat_reply_to)
     values ($1, $2, $3, $4, $5, $6, case when $3::text = 'chat' then $6::bigint end)
     on conflict (application_id) do update set last_message_id = greatest(conversations.last_message_id, excluded.last_message_id)
     returning id`,
    [row.application_id, accountId, row.destination === 'chat' ? 'chat' : 'private', peer?.telegramId ?? null, peer?.accessHash ?? null, sentId ?? 0],
  )
  const msg = await q1<{ id: ID }>(
    `insert into conversation_messages (conversation_id, direction, telegram_message_id, text) values ($1, 'out', $2, $3)
     on conflict (conversation_id, telegram_message_id) do nothing returning id`,
    [conv!.id, sentId, text],
  )
  if (msg) await queueDialog(msg.id, row.application_id)
}

export async function queueDialog(conversationMessageId: ID, applicationId: ID) {
  await q(
    `insert into outgoing_messages (application_id, conversation_message_id, kind)
     select ap.id, $1, 'bot_dialog' from applications ap join categories cat on cat.id = ap.category_id
     where ap.id = $2 and cat.bot_send_replies and coalesce(nullif(cat.bot_replies_chat, ''), cat.bot_chat_id) <> ''
     on conflict (conversation_message_id) where kind = 'bot_dialog' do nothing`,
    [conversationMessageId, applicationId],
  )
}

interface Actor {
  accountId: ID
  accountName: string
  /** The source chat as this account sees it; null when the account is not a member. */
  chat: { telegram_id: string; access_hash: string | null } | null
}

const ROLE_LABEL = { sender: 'отправителей', spammer: 'чаттеров' } as const

/**
 * Picks who replies: category senders write DMs, spammers answer in chats, least recently used first.
 * Categories without accounts for that role keep the old behaviour — the account that parsed the message replies.
 */
async function pickActor(row: OutboxRow): Promise<Actor> {
  const parser: Actor = { accountId: row.account_id, accountName: row.account_name, chat: { telegram_id: row.src_telegram_id, access_hash: row.src_access_hash } }
  if (!row.category_id) return parser
  const role = row.destination === 'chat' ? 'spammer' : 'sender'
  const candidates = await q<{ account_id: ID; display_name: string; status: string; chat_telegram_id: string | null; chat_access_hash: string | null }>(
    `select ca.account_id, acc.display_name, acc.status, ch.telegram_id as chat_telegram_id, ch.access_hash as chat_access_hash
     from category_accounts ca
     join telegram_accounts acc on acc.id = ca.account_id
     left join telegram_chats ch on ch.account_id = ca.account_id and ch.telegram_id = $3 and ch.status in ('active', 'stopped')
     where ca.category_id = $1 and ca.role = $2
     order by (ca.account_id = $4) desc, ca.last_used_at nulls first, ca.created_at`,
    [row.category_id, role, row.src_telegram_id, row.sender_account_id],
  )
  if (!candidates.length) return parser
  const active = candidates.filter((c) => c.status === 'active')
  if (!active.length) throw new Error(`Нет активных ${ROLE_LABEL[role]} в категории — авторизуйте аккаунты или выберите другие`)
  const toActor = (c: (typeof active)[number]): Actor => ({
    accountId: c.account_id,
    accountName: c.display_name,
    chat: c.account_id === row.account_id ? parser.chat : c.chat_telegram_id ? { telegram_id: c.chat_telegram_id, access_hash: c.chat_access_hash } : null,
  })
  const usable = active.map(toActor).filter((a) => (role === 'spammer' ? !!a.chat : !!a.chat || !!row.author_username))
  if (!usable.length) {
    throw new Error(
      role === 'spammer'
        ? `Ни один чаттер категории не состоит в чате «${row.src_title}» — добавьте чаттерам этот чат`
        : 'У автора нет @username, а отправители категории не состоят в его чате — написать ему некому',
    )
  }
  const actor = usable[0]
  await q('update category_accounts set last_used_at = now() where category_id = $1 and account_id = $2 and role = $3', [row.category_id, actor.accountId, role])
  await q('update outgoing_messages set sender_account_id = $2 where id = $1', [row.id, actor.accountId])
  return actor
}

// Supergroups and channels share message IDs across members; basic groups number messages per account.
const sharedMessageIds = (telegramId: string) => telegramId.startsWith('-100')

/** Workspace-local time as "09:23:00 2025-12-01" — the format the operator reads in the test group. */
async function localStamp() {
  const s = await q1<{ tz: string | null }>(`select data->>'timezone' as tz from app_settings where id = 1`).catch(() => null)
  const tz = s?.tz || 'Europe/Moscow'
  const format = (timeZone: string) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('ru-RU', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date())
        .map((x) => [x.type, x.value]),
    )
  let p: Record<string, string>
  try {
    p = format(tz)
  } catch {
    p = format('UTC')
  }
  return `${p.hour}:${p.minute}:${p.second} ${p.year}-${p.month}-${p.day}`
}

/** Test-mode card: the lead plus the reply the account would have sent, exactly as it would have been sent. */
async function testReplyText(r: OutboxRow, actorName: string, reply: string) {
  const link = messageLink(r)
  const where = r.destination === 'chat' ? 'в чат' : 'в ЛС'
  return [
    `userid: ${r.author_telegram_id ?? '—'}`,
    `username: ${r.author_username ? `@${r.author_username}` : 'Юзернейма нет'}`,
    `Канал: ${link ? link.replace(/^https:\/\//, '') : r.src_title}`,
    '📩:',
    clip(r.text, 1800),
    '',
    `Я ${actorName}, не стал отвечать ${where} в ${await localStamp()} — тестовый режим, не отправил📝:`,
    clip(reply, 1800),
  ].join('\n')
}

/** The test group as the actor sees it: its own chat row first, then the client's entity cache. */
async function testGroupPeer(client: Awaited<ReturnType<ClientProvider>>['client'], actor: Actor, chatId: string) {
  const own = await q1<{ telegram_id: string; access_hash: string | null }>(
    `select telegram_id, access_hash from telegram_chats where account_id = $1 and telegram_id = $2 order by (status = 'active') desc limit 1`,
    [actor.accountId, chatId],
  )
  if (own) return inputPeerFor(own)
  const id = bigInt(chatId)
  try {
    return await client.getInputEntity(id)
  } catch {
    // Fresh sessions have an empty entity cache; loading dialogs fills it with every chat the account is in.
    await client.getDialogs({ limit: 500 }).catch(() => [])
    try {
      return await client.getInputEntity(id)
    } catch {
      throw new Error(`${actor.accountName} не состоит в тестовой группе ${chatId} — добавьте аккаунт в группу`)
    }
  }
}

async function sendReply(row: OutboxRow, provider: ClientProvider) {
  if (!row.reply_test_mode) {
    const wait = await dailyLimitWait(row)
    if (wait) throw new DeferUntil('Дневной лимит ответов категории исчерпан — ответ ждёт', wait)
  }
  const text = await replyBody(row)
  const actor = await pickActor(row)
  row.actor_id = actor.accountId
  const isParser = actor.accountId === row.account_id
  const by = isParser ? '' : ` от ${actor.accountName}`
  const { client } = await provider(actor.accountId)

  if (row.reply_test_mode) {
    if (!row.reply_test_chat) throw new Error('Тестовый режим включён, но тестовая группа не указана')
    const peer = await testGroupPeer(client, actor, row.reply_test_chat)
    await client.sendMessage(peer, { message: await testReplyText(row, actor.accountName, text), linkPreview: false })
    return `Тестовый режим: ${actor.accountName} показал ответ в тестовой группе, автору не писал`
  }
  const source = actor.chat ? inputPeerFor(actor.chat) : null
  const canQuote = isParser || sharedMessageIds(row.src_telegram_id)

  if (row.destination === 'chat') {
    const sent = await client.sendMessage(source!, { message: text, ...(canQuote ? { replyTo: Number(row.telegram_message_id) } : {}) })
    await recordConversation(row, actor.accountId, text, sent?.id ?? null, null)
    return `Ответ отправлен в чат${by}`
  }

  if (!row.author_telegram_id) throw new Error('Автор сообщения неизвестен (анонимный админ или канал) — ответ в ЛС невозможен')
  let peer: Api.TypeInputPeer
  let accessHash: string | null = null
  if (isParser && row.author_access_hash) {
    peer = new Api.InputPeerUser({ userId: bigInt(row.author_telegram_id), accessHash: bigInt(row.author_access_hash) })
    accessHash = row.author_access_hash
  } else if (!isParser && row.author_username) {
    // Access hashes are per account, so another account has to resolve the author itself.
    peer = await client.getInputEntity(row.author_username)
  } else if (source && canQuote) {
    peer = new Api.InputPeerUserFromMessage({ peer: source, msgId: Number(row.telegram_message_id), userId: bigInt(row.author_telegram_id) })
  } else {
    throw new Error('Не удалось найти автора от имени выбранного отправителя')
  }
  const sent = await client.sendMessage(peer, { message: text })
  // A stable access hash lets later polls read the dialog without the source message.
  if (!accessHash) {
    if (peer instanceof Api.InputPeerUser) accessHash = peer.accessHash.toString()
    else {
      const user = await client.getEntity(peer).catch(() => null)
      if (user instanceof Api.User && user.accessHash) accessHash = user.accessHash.toString()
    }
  }
  await recordConversation(row, actor.accountId, text, sent?.id ?? null, { telegramId: row.author_telegram_id, accessHash })
  return `Ответ отправлен в ЛС ${row.author_username ? `@${row.author_username}` : row.author_name}${by}`
}

async function send(row: OutboxRow, provider: ClientProvider): Promise<string> {
  switch (row.kind) {
    case 'notify': {
      if (!row.notify_account_id || !row.notify_telegram_id) throw new Error('Группа для заявок категории не выбрана')
      const { client } = await provider(row.notify_account_id)
      await client.sendMessage(inputPeerFor({ telegram_id: row.notify_telegram_id, access_hash: row.notify_access_hash }), { message: leadText(row), linkPreview: false })
      return 'Заявка отправлена в группу категории через аккаунт'
    }
    case 'bot_application': {
      const target = botTarget(row, 'applications')
      const sent = await botSend((await botForCategory(row.bot_id)).token, target, leadText(row))
      await q('update outgoing_messages set bot_message_id = $2, bot_chat = $3 where id = $1', [row.id, sent.message_id, target.chatId])
      return 'Бот отправил заявку в группу'
    }
    case 'bot_edit': {
      const card = await q1<{ status: string; bot_message_id: string | null }>(
        `select status, bot_message_id::text from outgoing_messages where application_id = $1 and kind = 'bot_application'`,
        [row.application_id],
      )
      if (!card || card.status === 'failed') return 'Карточка заявки не отправлена — изменять нечего'
      if (card.status !== 'sent') throw new DeferDelivery()
      if (!card.bot_message_id) return 'Карточка отправлена до обновления — список чатов в ней не изменить'
      try {
        await botCall((await botForCategory(row.bot_id)).token, 'editMessageText', {
          chat_id: botTarget(row, 'applications').chatId,
          message_id: Number(card.bot_message_id),
          text: leadText(row),
          link_preview_options: { is_disabled: true },
        })
      } catch (err) {
        if (!(err instanceof BotApiError && /not modified/i.test(err.message))) throw err
      }
      return 'Бот дописал чаты в карточку заявки'
    }
    case 'bot_keyword': {
      const target = botTarget(row, 'keywords')
      const sent = await botSend((await botForCategory(row.bot_id)).token, target, leadText(row))
      await q('update outgoing_messages set bot_message_id = $2, bot_chat = $3 where id = $1', [row.id, sent.message_id, target.chatId])
      return 'Бот отправил сообщение по ключевым словам'
    }
    case 'bot_reaction': {
      const emoji = VERDICT_EMOJI[row.outcome as keyof typeof VERDICT_EMOJI]
      if (!emoji) return 'Вердикт AI изменился — реакция не нужна'
      if (row.keyword_status === 'pending' || row.keyword_status === 'sending') throw new DeferDelivery()
      if (row.keyword_status !== 'sent' || !row.keyword_bot_message_id) {
        throw new BotApiError('Сообщение по ключевым словам не было отправлено ботом — реакцию поставить некуда', 0, null)
      }
      await botReact((await botForCategory(row.bot_id)).token, botTarget(row, 'keywords').chatId, Number(row.keyword_bot_message_id), emoji)
      return `Бот поставил ${emoji}`
    }
    case 'bot_dialog': {
      const thread = cardThread(row)
      // Waiting a moment for the card keeps the dialog attached to its lead instead of floating loose.
      if (thread.wait) throw new DeferDelivery()
      const text = dialogText(row, await dialogActorName(row), thread.replyTo !== null)
      await botSend((await botForCategory(row.bot_id)).token, botTarget(row, 'replies'), text, [], { replyTo: thread.replyTo ?? undefined })
      return row.dialog_direction === 'in' ? 'Бот переслал ответ автора' : 'Бот переслал ответ аккаунта'
    }
    case 'bot_dialog_event': {
      const thread = cardThread(row)
      if (thread.wait) throw new DeferDelivery()
      await botSend((await botForCategory(row.bot_id)).token, botTarget(row, 'replies'), row.body ?? '', [], { replyTo: thread.replyTo ?? undefined })
      return 'Бот сообщил о смене статуса переписки'
    }
    case 'dialog_reply':
      return sendDialogReply(row, provider)
    case 'spam_redirect': {
      const wait = await dailyLimitWait(row)
      if (wait) throw new DeferUntil('Дневной лимит ответов категории исчерпан — передача лида ждёт', wait)
      return sendSpamRedirect(row, provider)
    }
    case 'reply':
      return sendReply(row, provider)
  }
}

/** Workspace time zone, read once per delivery batch. */
async function workspaceTimezone() {
  const s = await q1<{ tz: string | null }>(`select data->>'timezone' as tz from app_settings where id = 1`).catch(() => null)
  return s?.tz || 'Europe/Moscow'
}

/** When the reply has to wait for the category's working hours: the opening moment, else null. */
function scheduleWait(row: OutboxRow, timezone: string) {
  if (!SCHEDULED_KINDS.has(row.kind) || row.reply_test_mode) return null
  const schedule = normalizeSchedule(row.schedule)
  if (!schedule.enabled || isWithinSchedule(schedule, timezone)) return null
  return nextScheduleOpening(schedule, timezone)
}

const isBotKind = (k: Kind) => k.startsWith('bot_')

/** Sends queued notifications, bot posts and replies. Each row is attempted at most MAX_ATTEMPTS times. */
export async function deliverPending(provider: ClientProvider, opts: { deadline: number; delayMs: number; limit?: number }) {
  const claimed = await q<{ id: ID }>(
    `update outgoing_messages set status = 'sending', locked_at = now(), attempts = attempts + 1
     where id in (select id from outgoing_messages where status = 'pending' and next_attempt_at <= now()
                  order by created_at for update skip locked limit $1)
     returning id`,
    [opts.limit ?? 20],
  )
  let sent = 0
  let timezone: string | null = null
  for (const { id } of claimed) {
    const row = await q1<OutboxRow>(LOAD, [id])
    if (!row) {
      await q(`update outgoing_messages set status = 'failed', error = 'Исходное сообщение удалено', locked_at = null where id = $1`, [id])
      continue
    }
    if (Date.now() > opts.deadline) {
      await q(`update outgoing_messages set status = 'pending', attempts = attempts - 1, locked_at = null where id = $1`, [id])
      continue
    }
    if (SCHEDULED_KINDS.has(row.kind)) {
      timezone ??= await workspaceTimezone()
      const opens = scheduleWait(row, timezone)
      if (opens) {
        await q(
          `update outgoing_messages set status = 'pending', attempts = attempts - 1, locked_at = null, next_attempt_at = $2,
             error = 'Ждёт рабочего времени категории' where id = $1`,
          [id, opens],
        )
        continue
      }
    }
    const bot = isBotKind(row.kind)
    try {
      const summary = await send(row, provider)
      await q(`update outgoing_messages set status = 'sent', sent_at = now(), error = null, locked_at = null where id = $1`, [id])
      // Mirroring every keyword hit and dialog line into the journal would drown it; only key deliveries are logged.
      if (row.kind !== 'bot_keyword' && row.kind !== 'bot_dialog' && row.kind !== 'bot_reaction' && row.kind !== 'bot_edit' && row.kind !== 'bot_dialog_event') {
        await logEvent({
          level: 'info',
          type: row.kind === 'reply' || row.kind === 'dialog_reply' || row.kind === 'spam_redirect' ? 'reply_sent' : 'application_delivered',
          accountId: row.kind === 'notify' ? row.notify_account_id : bot ? null : (row.actor_id ?? row.account_id),
          chatId: row.src_chat_id,
          categoryId: row.category_id,
          messageId: row.message_id,
          summary,
        })
      }
      sent++
    } catch (err) {
      if (err instanceof DeferDelivery) {
        await q(
          `update outgoing_messages set status = 'pending', attempts = attempts - 1, locked_at = null, next_attempt_at = now() + interval '30 seconds' where id = $1`,
          [id],
        )
        continue
      }
      if (err instanceof DeferUntil) {
        await q(
          `update outgoing_messages set status = 'pending', attempts = attempts - 1, locked_at = null, next_attempt_at = $2, error = $3 where id = $1`,
          [id, err.at, err.message],
        )
        continue
      }
      if (err instanceof BotApiError && err.migrateTo && err.chatId && (await followMigratedGroup(err.chatId, String(err.migrateTo)))) {
        await q(`update outgoing_messages set status = 'pending', attempts = attempts - 1, locked_at = null, next_attempt_at = now() where id = $1`, [id])
        continue
      }
      const wait = err instanceof BotApiError ? err.retryAfter : floodWaitSeconds(err)
      const code = err instanceof BotApiError ? `BOT_${err.code}` : telegramErrorCode(err)
      // 400/403 from the Bot API (wrong chat, bot kicked, no rights) will not fix themselves on retry.
      const permanent =
        err instanceof FinalDeliveryError || (err instanceof BotApiError && (err.code === 400 || err.code === 401 || err.code === 403 || err.code === 0))
      const final = wait === null && (permanent || row.attempts >= MAX_ATTEMPTS)
      const retrySeconds = wait ?? 60 * 2 ** (row.attempts - 1)
      await q(
        `update outgoing_messages set status = $2, error = $3, locked_at = null, next_attempt_at = now() + make_interval(secs => $4) where id = $1`,
        [id, final ? 'failed' : 'pending', errorText(err), retrySeconds],
      )
      const what: Record<Kind, string> = {
        notify: 'Заявка не отправлена в группу',
        bot_application: 'Бот не отправил заявку',
        bot_keyword: 'Бот не отправил сообщение по ключам',
        bot_dialog: 'Бот не переслал переписку',
        bot_reaction: 'Бот не поставил реакцию',
        bot_edit: 'Бот не обновил карточку заявки',
        reply: 'Ответ автору не отправлен',
        dialog_reply: 'AI не продолжил переписку',
        bot_dialog_event: 'Бот не сообщил о статусе переписки',
        spam_redirect: 'Лид не передан сендеру',
      }
      await logEvent({
        level: final ? 'error' : 'warning',
        type: 'delivery_error',
        accountId: bot ? null : (row.actor_id ?? row.account_id),
        chatId: row.src_chat_id,
        categoryId: row.category_id,
        messageId: row.message_id,
        summary: `${what[row.kind]}: ${errorText(err)}${final ? '' : ` — повтор через ${retrySeconds} с`}`,
        details: { code, attempt: row.attempts, kind: row.kind },
      })
    }
    if (opts.delayMs > 0 && !bot) await sleep(opts.delayMs)
  }
  return sent
}

export async function requeueStuckDeliveries() {
  await q(`update outgoing_messages set status = 'pending', locked_at = null where status = 'sending' and locked_at < now() - interval '5 minutes'`)
}
