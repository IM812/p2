import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { parseChatLink } from '../chat-link'
import { textHash } from '../pipeline/text'
import { q, q1 } from '../server/db'
import { READING_ROLES, type ID } from '../types'
import { errorText, floodWaitSeconds, logEvent, sleep, telegramErrorCode } from './events'
import { serviceChatClause } from './service-chats'
import { describeEntity, inputChannelFor } from './tg-client'

const UPSERT_CHAT = `
  insert into telegram_chats (account_id, telegram_id, title, type, username, access_hash, status, last_message_preview, last_activity_at, last_message_id)
  values ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9)
  on conflict (account_id, telegram_id) do update set
    title = excluded.title, type = excluded.type, username = excluded.username,
    access_hash = coalesce(excluded.access_hash, telegram_chats.access_hash),
    last_message_id = coalesce(telegram_chats.last_message_id, excluded.last_message_id),
    member_since = case when telegram_chats.status = 'unavailable' then now() else telegram_chats.member_since end,
    status = case when telegram_chats.status in ('unavailable','access_error')
                  then case when telegram_chats.category_id is null then 'pending' else 'stopped' end
                  else telegram_chats.status end,
    updated_at = now()
  returning id`

export async function upsertChat(
  accountId: ID,
  telegramId: string,
  info: NonNullable<ReturnType<typeof describeEntity>>,
  preview: string | null,
  date: Date | null,
  topMessageId: number | null,
) {
  const row = await q1<{ id: ID }>(UPSERT_CHAT, [accountId, telegramId, info.title || 'Без названия', info.type, info.username, info.accessHash, preview?.slice(0, 200) ?? null, date, topMessageId])
  return row!.id
}

const MAX_MEMBERSHIP_CHECKS = 60
const NOT_A_MEMBER = new Set(['CHANNEL_PRIVATE', 'CHANNEL_INVALID', 'CHANNEL_BANNED', 'USER_BANNED_IN_CHANNEL'])

function canCheckMembership(chat: { telegram_id: string; access_hash: string | null }) {
  return chat.telegram_id.startsWith('-100') && !!chat.access_hash
}

// iterDialogs can end early when Telegram returns a short page, so a chat missing from the list is not proof it was left.
async function stillMember(client: TelegramClient, chat: { telegram_id: string; access_hash: string | null }) {
  try {
    const res = await client.invoke(new Api.channels.GetChannels({ id: [inputChannelFor(chat)] }))
    const channel = res.chats[0]
    return channel instanceof Api.Channel && !channel.left
  } catch (err) {
    const code = telegramErrorCode(err)
    return !(code && NOT_A_MEMBER.has(code))
  }
}

export async function syncChats(client: TelegramClient, accountId: ID, opts: { quiet?: boolean } = {}) {
  const seen: string[] = []
  for await (const dialog of client.iterDialogs({})) {
    const info = describeEntity(dialog.entity)
    if (!info || !dialog.id) continue
    const telegramId = dialog.id.toString()
    seen.push(telegramId)
    await upsertChat(accountId, telegramId, info, dialog.message?.message ?? null, dialog.date ? new Date(dialog.date * 1000) : null, dialog.message?.id ?? null)
  }
  const missing = await q<{ id: ID; telegram_id: string; access_hash: string | null }>(
    `select id, telegram_id, access_hash from telegram_chats
     where account_id = $1 and not (telegram_id = any($2::text[])) and status <> 'unavailable'`,
    [accountId, seen],
  )
  const lostIds: ID[] = []
  let checked = 0
  for (const chat of missing) {
    if (checked < MAX_MEMBERSHIP_CHECKS && canCheckMembership(chat)) {
      checked++
      if (await stillMember(client, chat)) continue
    } else if (canCheckMembership(chat)) {
      continue
    }
    lostIds.push(chat.id)
  }
  const gone = lostIds.length
    ? await q<{ id: ID }>(`update telegram_chats set status = 'unavailable', updated_at = now() where id = any($1::uuid[]) returning id`, [lostIds])
    : []
  if (gone.length) {
    await q(
      `insert into chat_losses (account_id, chat_id, title, source)
       select $1, c.id, c.title, 'sync' from telegram_chats c where c.id = any($2::uuid[])`,
      [accountId, gone.map((g) => g.id)],
    )
  }
  await q(`update telegram_accounts set last_activity_at = now() where id = $1`, [accountId])
  if (opts.quiet && gone.length === 0) return seen.length
  await logEvent({
    level: 'info',
    type: 'settings_changed',
    accountId,
    summary: `Список чатов обновлён: ${seen.length} доступно${gone.length ? `, ${gone.length} больше недоступны` : ''}`,
  })
  return seen.length
}

export { parseChatLink }

export interface JoinedChat {
  chatId: ID
  telegramId: string
  title: string
  username: string | null
  alreadyMember: boolean
}

const markedId = (chat: Api.Channel | Api.Chat) => (chat instanceof Api.Channel ? `-100${chat.id.toString()}` : `-${chat.id.toString()}`)

async function storeJoined(accountId: ID, chats: Api.TypeChat[], alreadyMember: boolean): Promise<JoinedChat | null> {
  for (const chat of chats) {
    if (!(chat instanceof Api.Channel || chat instanceof Api.Chat)) continue
    const info = describeEntity(chat)
    if (!info) continue
    const telegramId = markedId(chat)
    const chatId = await upsertChat(accountId, telegramId, info, null, new Date(), null)
    return { chatId, telegramId, title: info.title, username: info.username ?? null, alreadyMember }
  }
  return null
}

/**
 * A broadcast channel's own posts are never leads — the people are in its comments. When the joined chat is a
 * channel with a linked discussion group, the account joins that group too and it becomes the monitored source.
 * Any failure keeps the channel itself, so a channel with closed comments still counts as joined.
 */
async function preferDiscussion(client: TelegramClient, accountId: ID, chats: Api.TypeChat[], joined: JoinedChat | null): Promise<JoinedChat | null> {
  const channel = chats.find((c): c is Api.Channel => c instanceof Api.Channel && Boolean(c.broadcast))
  if (!joined || !channel?.accessHash) return joined
  try {
    const full = await client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: channel.id, accessHash: channel.accessHash }) }))
    const linkedId = full.fullChat instanceof Api.ChannelFull ? full.fullChat.linkedChatId : undefined
    const group = linkedId ? full.chats.find((c): c is Api.Channel => c instanceof Api.Channel && c.id.eq(linkedId)) : undefined
    if (!group?.accessHash) return joined
    if (!group.left) return (await storeJoined(accountId, [group], true)) ?? joined
    const updates = (await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: group.id, accessHash: group.accessHash }) }))) as Api.TypeUpdates
    return (await storeJoined(accountId, 'chats' in updates && updates.chats.length ? updates.chats : [group], false)) ?? joined
  } catch (err) {
    if (floodWaitSeconds(err) !== null) throw err
    const code = telegramErrorCode(err)
    await logEvent({ level: 'warning', type: 'chat_joined', accountId, chatId: joined.chatId, summary: `Не удалось вступить в обсуждение канала «${joined.title}»: ${code ?? String(err)}` })
    return joined
  }
}

/**
 * Joins by @username / t.me link / invite link and records the chat. Returns null only when Telegram accepted
 * the request but did not return the chat (join requests awaiting approval surface as INVITE_REQUEST_SENT errors).
 */
export async function joinByLink(client: TelegramClient, accountId: ID, link: string): Promise<JoinedChat | null> {
  const target = parseChatLink(link)
  const store = async (chats: Api.TypeChat[], alreadyMember: boolean) => preferDiscussion(client, accountId, chats, await storeJoined(accountId, chats, alreadyMember))
  try {
    if (target.kind === 'invite') {
      const updates = (await client.invoke(new Api.messages.ImportChatInvite({ hash: target.value }))) as Api.TypeUpdates
      return store('chats' in updates ? updates.chats : [], false)
    }
    const entity = await client.getInputEntity(target.value)
    if (!(entity instanceof Api.InputPeerChannel)) throw new Error('По этой ссылке находится не группа и не канал')
    const updates = (await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: entity.channelId, accessHash: entity.accessHash }) }))) as Api.TypeUpdates
    return store('chats' in updates ? updates.chats : [], false)
  } catch (err) {
    if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
    if (target.kind === 'invite') {
      const invite = await client.invoke(new Api.messages.CheckChatInvite({ hash: target.value }))
      return invite instanceof Api.ChatInviteAlready ? store([invite.chat], true) : null
    }
    return store([await client.getEntity(target.value)] as Api.TypeChat[], true)
  }
}

export async function joinChat(client: TelegramClient, accountId: ID, link: string) {
  const joined = await joinByLink(client, accountId, link)
  if (!joined) await syncChats(client, accountId)
  await logEvent({
    level: 'info',
    type: 'chat_joined',
    accountId,
    chatId: joined?.chatId ?? null,
    summary: joined && !joined.alreadyMember ? `Аккаунт вступил в «${joined.title}»` : `Аккаунт уже состои�� в ${joined?.title ?? link}, список чатов обновлён`,
  })
}

export async function leaveChat(client: TelegramClient, accountId: ID, chatId: ID) {
  const chat = await q1<{ telegram_id: string; access_hash: string | null; title: string }>(
    'select telegram_id, access_hash, title from telegram_chats where id = $1 and account_id = $2',
    [chatId, accountId],
  )
  if (!chat) throw new Error('Чат не найден')
  if (chat.telegram_id.startsWith('-100')) {
    await client.invoke(new Api.channels.LeaveChannel({ channel: inputChannelFor(chat) }))
  } else {
    await client.invoke(new Api.messages.DeleteChatUser({ chatId: bigInt(chat.telegram_id.slice(1)), userId: new Api.InputUserSelf() }))
  }
  await q(`update telegram_chats set status = 'unavailable', updated_at = now() where id = $1`, [chatId])
  await logEvent({ level: 'warning', type: 'chat_left', accountId, chatId, summary: `Аккаунт вышел из «${chat.title}»` })
}

const TELEGRAM_SERVICE_USER_ID = '777000'
const LEAVE_PACE_MS = 1200
const MAX_FLOOD_SLEEP_S = 300

/**
 * Empties an account: leaves every group and channel and deletes every private dialog (for the account only,
 * the other side keeps their copy). Telegram's own service chat and Saved Messages stay — login codes arrive there.
 * Stored chats are marked unavailable rather than deleted, so already parsed messages are kept.
 */
export async function leaveAll(client: TelegramClient, accountId: ID) {
  const dialogs = new Map<string, Api.TypeChat | Api.User>()
  for (const folder of [0, 1]) {
    for await (const dialog of client.iterDialogs({ folder })) {
      const entity = dialog.entity
      if (!dialog.id || !entity) continue
      if (entity instanceof Api.User && (entity.self || entity.id.toString() === TELEGRAM_SERVICE_USER_ID)) continue
      if (entity instanceof Api.Channel || entity instanceof Api.Chat || entity instanceof Api.User) dialogs.set(dialog.id.toString(), entity)
    }
  }

  const withFloodRetry = async (fn: () => Promise<unknown>) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await fn()
        return
      } catch (err) {
        if (attempt < 3 && /disconnected|reconnect/i.test(errorText(err))) {
          await client.connect().catch(() => {})
          await sleep(3000)
          continue
        }
        const wait = floodWaitSeconds(err)
        if (wait === null || wait > MAX_FLOOD_SLEEP_S || attempt >= 3) throw err
        await sleep((wait + 2) * 1000)
      }
    }
  }

  const IGNORED = new Set(['USER_NOT_PARTICIPANT', 'CHANNEL_PRIVATE', 'CHANNEL_INVALID', 'CHAT_ID_INVALID', 'PEER_ID_INVALID', 'CHAT_INVALID', 'CHANNEL_PUBLIC_GROUP_NA'])
  let left = 0
  const failures: string[] = []
  for (const [telegramId, entity] of dialogs) {
    try {
      if (entity instanceof Api.Channel) {
        // Channels the account owns are its own assets (repost targets), not subscriptions.
        if (!entity.accessHash || entity.creator) continue
        await withFloodRetry(() => client.invoke(new Api.channels.LeaveChannel({ channel: new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash! }) })))
      } else if (entity instanceof Api.Chat) {
        await withFloodRetry(() => client.invoke(new Api.messages.DeleteChatUser({ chatId: entity.id, userId: new Api.InputUserSelf() })))
      } else {
        const peer = await client.getInputEntity(entity)
        await withFloodRetry(async () => {
          for (let i = 0; i < 20; i++) {
            const res = await client.invoke(new Api.messages.DeleteHistory({ peer, maxId: 0, revoke: false }))
            if (!res.offset) break
          }
        })
      }
      left++
    } catch (err) {
      const code = telegramErrorCode(err)
      if (!(code && IGNORED.has(code))) failures.push(`${telegramId}: ${code ?? errorText(err)}`)
    }
    await sleep(LEAVE_PACE_MS)
  }

  await q(`update telegram_chats set status = 'unavailable', updated_at = now() where account_id = $1 and status <> 'unavailable'`, [accountId])
  await logEvent({
    level: failures.length ? 'warning' : 'info',
    type: 'chat_left',
    accountId,
    summary: `Аккаунт очищен: вышел из ${left} из ${dialogs.size} диалогов${failures.length ? `, ошибок ${failures.length}` : ''}`,
  })
  if (failures.length) throw new Error(`Не удалось выйти из ${failures.length} диалогов: ${failures.slice(0, 3).join('; ')}`)
}

// ───────────── Incoming messages ─────────────

export interface MonitoredChat {
  id: ID
  categoryIds: ID[]
  title: string
}

export const READING_ROLES_SQL = `(${READING_ROLES.map((r) => `'${r}'`).join(', ')})`

/**
 * A chat is read by exactly one account: a parser or universal account, and when several of them sit in the same
 * chat, only the one with the lowest id. Senders, spammers, inviters and commenters never feed parsing.
 */
export function readingChatClause(alias: string) {
  return `exists (select 1 from telegram_accounts ra where ra.id = ${alias}.account_id and ra.role in ${READING_ROLES_SQL})
    and not exists (
      select 1 from telegram_chats o join telegram_accounts oa on oa.id = o.account_id
      where o.telegram_id = ${alias}.telegram_id and o.account_id < ${alias}.account_id and o.status in ('active', 'pending')
        and oa.role in ${READING_ROLES_SQL} and oa.status = 'active' and oa.session_encrypted is not null)`
}

/**
 * Shared pool: every chat feeds every active category — only each category's keywords decide what it keeps.
 * Stopped or broken chats, any category's notification group and chats of non-reading roles are never a source.
 */
export async function resolveMonitoredChat(accountId: ID, telegramId: string): Promise<MonitoredChat | null> {
  const row = await q1<{ id: ID; title: string; category_ids: ID[] | null }>(
    `select c.id, c.title,
       array(select k.id from categories k where k.status = 'active' order by k.created_at) as category_ids
     from telegram_chats c
     where c.account_id = $1 and c.telegram_id = $2
       and c.status in ('active', 'pending')
       and not ${serviceChatClause('c')}
       and ${readingChatClause('c')}`,
    [accountId, telegramId],
  )
  if (!row?.category_ids?.length) return null
  return { id: row.id, categoryIds: row.category_ids, title: row.title }
}

export interface IncomingTelegramMessage {
  messageId: number
  text: string
  date: number
  senderId: string | null
  senderAccessHash: string | null
  authorName: string
  authorUsername: string | null
  replyTo?: ReplyInfo | null
}

export interface ReplyInfo {
  messageId: number
  text: string | null
  author: string | null
}

/**
 * The message this one answers. A stored copy is reused; otherwise it is fetched once, best effort.
 * In forum groups a plain post points at the topic root, which is not a real reply.
 */
export async function replyInfo(chatId: ID, msg: Api.Message): Promise<ReplyInfo | null> {
  const header = msg.replyTo instanceof Api.MessageReplyHeader ? msg.replyTo : null
  const replyId = header?.replyToMsgId
  if (!header || !replyId || (header.forumTopic && !header.replyToTopId)) return null
  const stored = await q1<{ text: string; author_name: string }>(
    'select text, author_name from incoming_messages where chat_id = $1 and telegram_message_id = $2 limit 1',
    [chatId, replyId],
  )
  if (stored) return { messageId: replyId, text: stored.text, author: stored.author_name }
  try {
    const reply = await msg.getReplyMessage()
    if (!reply) return { messageId: replyId, text: header.quoteText ?? null, author: null }
    const sender = senderInfo(reply.sender ?? (await reply.getSender().catch(() => undefined)))
    const text = (reply.message ?? '').trim() || header.quoteText || null
    return { messageId: replyId, text: text?.slice(0, 2000) ?? null, author: sender.skip ? 'бот' : sender.name || null }
  } catch {
    return { messageId: replyId, text: header.quoteText ?? null, author: null }
  }
}

export function senderInfo(sender: unknown) {
  if (sender instanceof Api.User) {
    if (sender.bot) return { skip: true as const }
    return {
      skip: false as const,
      id: sender.id.toString(),
      accessHash: sender.accessHash?.toString() ?? null,
      name: [sender.firstName, sender.lastName].filter(Boolean).join(' '),
      username: sender.username ?? null,
    }
  }
  if (sender instanceof Api.Channel || sender instanceof Api.Chat) {
    return { skip: false as const, id: null, accessHash: null, name: sender.title, username: sender instanceof Api.Channel ? (sender.username ?? null) : null }
  }
  return { skip: false as const, id: null, accessHash: null, name: '', username: null }
}

/** Returns true when the message was new and queued for the pipeline. */
export async function storeIncoming(accountId: ID, chat: MonitoredChat, m: IncomingTelegramMessage) {
  const text = m.text.trim()
  if (!text) return false
  // One copy per interested category: each goes through its own filters, AI, application and reactions.
  const inserted = await q<{ id: ID }>(
    `insert into incoming_messages (account_id, chat_id, category_id, telegram_message_id, text, text_hash, author_name, author_username, author_telegram_id, author_access_hash, sent_at,
       reply_to_message_id, reply_to_text, reply_to_author)
     select $1, $2, cat, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14 from unnest($3::uuid[]) as cat
     on conflict (chat_id, telegram_message_id, category_id) do nothing returning id`,
    [
      accountId,
      chat.id,
      chat.categoryIds,
      m.messageId,
      text.slice(0, 8000),
      textHash(text),
      m.authorName || 'Без имени',
      m.authorUsername,
      m.senderId,
      m.senderAccessHash,
      new Date(m.date * 1000),
      m.replyTo?.messageId ?? null,
      m.replyTo?.text ?? null,
      m.replyTo?.author ?? null,
    ],
  )
  await q(`update telegram_chats set last_message_id = greatest(coalesce(last_message_id, 0), $2) where id = $1`, [chat.id, m.messageId])
  if (!inserted.length) return false
  await q('insert into processing_results (message_id) select unnest($1::uuid[]) on conflict do nothing', [inserted.map((r) => r.id)])
  await q(
    `update telegram_chats set messages_processed = messages_processed + 1, last_message_preview = $2, last_activity_at = now() where id = $1`,
    [chat.id, text.slice(0, 200)],
  )
  await q(`update telegram_accounts set messages_processed = messages_processed + 1, last_activity_at = now() where id = $1`, [accountId])
  return true
}
