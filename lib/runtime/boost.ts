import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { z } from 'zod'
import { type BoostAction, type BoostSettings, normalizeBoostSettings } from '../api/boost'
import { parseChatLink } from '../chat-link'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { generateJson } from './ai-runner'
import { runMutualBoost } from './boost-mutual'
import { errorText, floodWaitSeconds, sleep, telegramErrorCode } from './events'
import type { ClientProvider } from './tg-client'

const MAX_ATTEMPTS = 3
/** One account never does two boost actions closer than this, whatever the channel. */
const ACCOUNT_GAP_MINUTES = 12
const ELIGIBLE = `a.status = 'active' and a.session_encrypted is not null`
/** Errors after which retrying the same account on the same channel is pointless. */
const FINAL_CODES = new Set([
  'CHANNELS_TOO_MUCH',
  'CHANNEL_PRIVATE',
  'CHANNEL_INVALID',
  'USERNAME_NOT_OCCUPIED',
  'USERNAME_INVALID',
  'INVITE_HASH_EXPIRED',
  'INVITE_HASH_INVALID',
  'USER_BANNED_IN_CHANNEL',
  'CHAT_WRITE_FORBIDDEN',
  'CHAT_GUEST_SEND_FORBIDDEN',
  'REACTION_INVALID',
  'REACTIONS_TOO_MANY',
  'MSG_ID_INVALID',
])

interface Campaign {
  id: ID
  name: string
  channel_link: string
  channel_id: string | null
  enabled: boolean
  settings: unknown
  planned_day: string | null
}

interface Task {
  id: ID
  campaign_id: ID
  account_id: ID
  action: BoostAction
  attempts: number
}

class Skip extends Error {}

async function timezone() {
  return (await q1<{ tz: string | null }>(`select data->>'timezone' as tz from app_settings where id = 1`).catch(() => null))?.tz || 'Europe/Moscow'
}

// ───────────── Planning ─────────────

/**
 * Once a day per channel: every subscribed account may look in (at most one visit a day), a few non-universal ones react
 * and one or two comment. Each action gets its own random moment inside the working hours that are still left today.
 */
async function planDay(c: Campaign, s: BoostSettings, tz: string) {
  const w = await q1<{ day: string; start: Date; end: Date }>(
    `select d::text as day,
            greatest(now() + interval '3 minutes', (d + make_interval(hours => $2)) at time zone $1) as start,
            (d + make_interval(hours => $3)) at time zone $1 as "end"
       from (select (now() at time zone $1)::date as d) x`,
    [tz, s.hours.from, s.hours.to],
  )
  if (!w) return
  await q('update boost_campaigns set planned_day = $2::date where id = $1', [c.id, w.day])
  if (new Date(w.end).getTime() - new Date(w.start).getTime() < 20 * 60_000) return
  const base = [c.id, w.day, w.start, w.end] as const
  const members = `from boost_members m join telegram_accounts a on a.id = m.account_id where m.campaign_id = $1 and ${ELIGIBLE}`
  const at = `$3::timestamptz + random() * ($4::timestamptz - $3::timestamptz)`
  const notToday = (action: string) =>
    `not exists (select 1 from boost_tasks o where o.account_id = a.id and o.action = '${action}' and o.plan_day = $2::date and o.status in ('scheduled', 'done'))`

  if (s.view.enabled) {
    await q(
      `insert into boost_tasks (campaign_id, account_id, action, plan_day, scheduled_at)
       select $1, a.id, 'view', $2::date, ${at} ${members} and random() * 100 < $5
       on conflict do nothing`,
      [...base, s.view.share],
    )
  }
  // An account reacts or comments on one channel a day at most, across every boost — the riskiest actions stay rare.
  if (s.react.enabled) {
    await q(
      `insert into boost_tasks (campaign_id, account_id, action, plan_day, scheduled_at)
       select $1, a.id, 'react', $2::date, ${at} ${members} and a.role <> 'universal' and ${notToday('react')} and random() * 100 < $5
       order by random() limit $6
       on conflict do nothing`,
      [...base, s.react.share, s.react.perDay],
    )
  }
  if (s.comment.enabled) {
    await q(
      `insert into boost_tasks (campaign_id, account_id, action, plan_day, scheduled_at)
       select $1, a.id, 'comment', $2::date, ${at} ${members} and a.role <> 'universal' and ${notToday('comment')}
       order by (select max(t.done_at) from boost_tasks t where t.account_id = a.id and t.action = 'comment') nulls first, random()
       limit $5
       on conflict do nothing`,
      [...base, s.comment.perDay],
    )
  }
}

async function planAll(tz: string) {
  const due = await q<Campaign>(
    `select * from boost_campaigns where enabled and (planned_day is null or planned_day < (now() at time zone $1)::date)`,
    [tz],
  )
  for (const c of due) await planDay(c, normalizeBoostSettings(c.settings), tz).catch((err) => console.error('[boost] plan failed', c.name, errorText(err)))
}

// ───────────── Execution ─────────────

async function claim() {
  return q1<Task>(
    `update boost_tasks set locked_at = now(), attempts = attempts + 1
      where id = (
        select t.id from boost_tasks t join boost_campaigns c on c.id = t.campaign_id
         where t.status = 'scheduled' and t.scheduled_at <= now() and c.enabled
           and (t.locked_at is null or t.locked_at < now() - interval '10 minutes')
         order by (t.action = 'subscribe') desc, t.scheduled_at
         for update of t skip locked limit 1)
      returning id, campaign_id, account_id, action, attempts`,
  )
}

async function postpone(task: Task, seconds: number, why: string) {
  await q(`update boost_tasks set locked_at = null, attempts = greatest(attempts - 1, 0), scheduled_at = now() + make_interval(secs => $2), error = $3 where id = $1`, [
    task.id,
    Math.round(seconds),
    why,
  ])
}

async function finish(task: Task, status: 'done' | 'skipped' | 'failed', fields: { detail?: string | null; error?: string | null; postId?: number | null }) {
  await q(`update boost_tasks set status = $2, done_at = now(), locked_at = null, detail = $3, error = $4, post_id = coalesce($5, post_id) where id = $1`, [
    task.id,
    status,
    fields.detail ?? null,
    fields.error ?? null,
    fields.postId ?? null,
  ])
}

/** Seconds until the channel's working hours open again, or 0 when they are open now. */
async function secondsUntilOpen(s: BoostSettings, tz: string) {
  const row = await q1<{ wait: number }>(
    `select case
       when extract(hour from now() at time zone $1) >= $2 and extract(hour from now() at time zone $1) < $3 then 0
       when extract(hour from now() at time zone $1) < $2 then extract(epoch from (((now() at time zone $1)::date + make_interval(hours => $2)) at time zone $1) - now())
       else extract(epoch from (((now() at time zone $1)::date + 1 + make_interval(hours => $2)) at time zone $1) - now())
     end::int as wait`,
    [tz, s.hours.from, s.hours.to],
  )
  return row?.wait ?? 0
}

async function resolveChannel(client: TelegramClient, link: string) {
  const target = parseChatLink(link)
  if (target.kind === 'username') {
    const entity = await client.getEntity(target.value)
    if (!(entity instanceof Api.Channel) || !entity.accessHash) throw new Skip('По ссылке не канал')
    if (entity.left) {
      await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash }) })).catch((err) => {
        if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
      })
    }
    return entity
  }
  const invite = await client.invoke(new Api.messages.CheckChatInvite({ hash: target.value }))
  if (invite instanceof Api.ChatInviteAlready && invite.chat instanceof Api.Channel) return invite.chat
  const updates = await client.invoke(new Api.messages.ImportChatInvite({ hash: target.value }))
  const channel = ('chats' in updates ? updates.chats : []).find((c): c is Api.Channel => c instanceof Api.Channel)
  if (!channel?.accessHash) throw new Error('Не удалось вступить в канал по приглашению')
  return channel
}

async function subscribe(client: TelegramClient, task: Task, c: Campaign) {
  const channel = await resolveChannel(client, c.channel_link)
  await q(
    `insert into boost_members (campaign_id, account_id, access_hash) values ($1, $2, $3)
     on conflict (campaign_id, account_id) do update set access_hash = excluded.access_hash`,
    [c.id, task.account_id, channel.accessHash!.toString()],
  )
  await q(`update boost_campaigns set channel_id = $2, channel_title = case when channel_title = '' then $3 else channel_title end where id = $1`, [
    c.id,
    channel.id.toString(),
    channel.title ?? '',
  ])
  return { detail: 'Подписался' }
}

async function peerFor(task: Task, c: Campaign) {
  const m = await q1<{ access_hash: string }>('select access_hash from boost_members where campaign_id = $1 and account_id = $2', [c.id, task.account_id])
  if (!m || !c.channel_id) throw new Skip('Аккаунт ещё не подписан на канал')
  return new Api.InputPeerChannel({ channelId: bigInt(c.channel_id), accessHash: bigInt(m.access_hash) })
}

/** Channel posts newest first, without service messages and forwarded reposts of other channels. */
async function recentPosts(client: TelegramClient, peer: Api.InputPeerChannel, limit: number, maxAgeHours: number) {
  const messages = await client.getMessages(peer, { limit })
  const since = Date.now() / 1000 - maxAgeHours * 3600
  return messages.filter((m): m is Api.Message => m instanceof Api.Message && m.date >= since)
}

async function view(client: TelegramClient, task: Task, c: Campaign, s: BoostSettings) {
  const peer = await peerFor(task, c)
  const posts = await recentPosts(client, peer, 10, 24 * 7)
  if (!posts.length) throw new Skip('В канале нет постов за неделю')
  const ids = posts.slice(0, s.view.posts).map((m) => m.id)
  await client.invoke(new Api.messages.GetMessagesViews({ peer, id: ids, increment: true }))
  await client.invoke(new Api.channels.ReadHistory({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }), maxId: ids[0] })).catch(() => {})
  return { detail: `Просмотрено постов: ${ids.length}`, postId: ids[0] }
}

async function react(client: TelegramClient, task: Task, c: Campaign, s: BoostSettings) {
  const peer = await peerFor(task, c)
  const posts = await recentPosts(client, peer, 6, 72)
  const mine = await q<{ post_id: string }>(`select post_id::text from boost_tasks where campaign_id = $1 and account_id = $2 and action = 'react' and status = 'done' and post_id is not null`, [
    c.id,
    task.account_id,
  ])
  const done = new Set(mine.map((r) => Number(r.post_id)))
  const candidates = posts.filter((m) => !done.has(m.id))
  if (!candidates.length) throw new Skip('Нет свежих постов без нашей реакции')
  // Fresher posts are likelier, like a person scrolling from the top.
  const post = candidates[Math.min(candidates.length - 1, Math.floor(Math.random() ** 2 * candidates.length))]
  await client.invoke(new Api.messages.GetMessagesViews({ peer, id: [post.id], increment: true }))
  await sleep(2000 + Math.random() * 5000)
  const emoji = s.react.emojis[Math.floor(Math.random() * s.react.emojis.length)]
  try {
    await client.invoke(new Api.messages.SendReaction({ peer, msgId: post.id, reaction: [new Api.ReactionEmoji({ emoticon: emoji })] }))
    return { detail: `Реакция ${emoji}`, postId: post.id }
  } catch (err) {
    // The channel may allow only some reactions; a thumbs-up is the most widely allowed one.
    if (telegramErrorCode(err) !== 'REACTION_INVALID' || emoji === '👍') throw err
    await client.invoke(new Api.messages.SendReaction({ peer, msgId: post.id, reaction: [new Api.ReactionEmoji({ emoticon: '👍' })] }))
    return { detail: 'Реакция 👍', postId: post.id }
  }
}

const commentSchema = z.object({
  skip: z.boolean().describe('true, если пост — реклама, розыгрыш или по нему нечего сказать'),
  comment: z.string().describe('Текст комментария'),
})

async function joinDiscussion(client: TelegramClient, peer: Api.InputPeerChannel) {
  const full = await client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }) }))
  const linkedId = full.fullChat instanceof Api.ChannelFull ? full.fullChat.linkedChatId : undefined
  const group = linkedId ? full.chats.find((ch): ch is Api.Channel => ch instanceof Api.Channel && ch.id.eq(linkedId)) : undefined
  if (!group?.accessHash) throw new Skip('У канала нет обсуждения — комментарии недоступны')
  await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: group.id, accessHash: group.accessHash }) })).catch((err) => {
    if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
  })
}

async function comment(client: TelegramClient, task: Task, c: Campaign, s: BoostSettings) {
  const peer = await peerFor(task, c)
  const posts = (await recentPosts(client, peer, 8, 48)).filter((m) => (m.message ?? '').trim().length >= 40)
  const taken = await q<{ post_id: string }>(`select post_id::text from boost_tasks where campaign_id = $1 and action = 'comment' and status = 'done' and post_id is not null`, [c.id])
  const used = new Set(taken.map((r) => Number(r.post_id)))
  // One of our comments per post: two accounts agreeing under the same post looks staged.
  const post = posts.find((m) => !used.has(m.id))
  if (!post) throw new Skip('Нет свежего поста с текстом, где мы ещё не комментировали')
  const out = await generateJson(commentSchema, {
    stage: 'channel_boost',
    model: s.comment.model || undefined,
    temperature: 0.9,
    instructions: `${s.comment.prompt}\n\nЕсли пост — реклама, розыгрыш или по нему нечего сказать по-человечески, верни skip: true.`,
    prompt: `Канал: «${c.name}»\n\nПост:\n${post.message.slice(0, 2000)}`,
  })
  const text = out.comment.trim().replace(/^["«]|["»]$/g, '')
  if (out.skip || text.length < 3) throw new Skip('AI решил не комментировать этот пост')
  await client.invoke(new Api.messages.GetMessagesViews({ peer, id: [post.id], increment: true }))
  await sleep(4000 + Math.random() * 8000)
  const send = () => client.sendMessage(peer, { message: text.slice(0, 600), commentTo: post.id, linkPreview: false })
  try {
    await send()
  } catch (err) {
    const code = telegramErrorCode(err)
    if (code !== 'CHAT_WRITE_FORBIDDEN' && code !== 'CHAT_GUEST_SEND_FORBIDDEN') throw err
    await joinDiscussion(client, peer)
    await sleep(3000 + Math.random() * 4000)
    await send()
  }
  return { detail: text, postId: post.id }
}

async function execute(provider: ClientProvider, task: Task, tz: string) {
  const c = await q1<Campaign>('select * from boost_campaigns where id = $1', [task.campaign_id])
  if (!c) return
  const s = normalizeBoostSettings(c.settings)
  if (task.action !== 'subscribe' && !s[task.action].enabled) return finish(task, 'skipped', { error: 'Действие выключено в настройках' })

  const account = await q1<{ ok: boolean; recent: boolean }>(
    `select (${ELIGIBLE}) as ok,
            exists (select 1 from boost_tasks t where t.account_id = a.id and t.status = 'done' and t.done_at > now() - make_interval(mins => $2)) as recent
       from telegram_accounts a where a.id = $1`,
    [task.account_id, ACCOUNT_GAP_MINUTES],
  )
  if (!account?.ok) return finish(task, 'skipped', { error: 'Аккаунт не активен или не авторизован' })
  if (account.recent) return postpone(task, (ACCOUNT_GAP_MINUTES + Math.random() * 25) * 60, 'Аккаунт только что действовал — отложено')
  // Subscriptions follow their own spread window; everything else only happens in working hours.
  if (task.action !== 'subscribe') {
    const wait = await secondsUntilOpen(s, tz)
    if (wait > 0) return postpone(task, wait + Math.random() * 90 * 60, 'Ждёт часов активности')
  }

  const { client, release } = await provider(task.account_id)
  try {
    const result =
      task.action === 'subscribe'
        ? await subscribe(client, task, c)
        : task.action === 'view'
          ? await view(client, task, c, s)
          : task.action === 'react'
            ? await react(client, task, c, s)
            : await comment(client, task, c, s)
    await finish(task, 'done', result)
  } finally {
    await release().catch(() => {})
  }
}

async function handleError(task: Task, err: unknown) {
  if (err instanceof Skip) return finish(task, 'skipped', { error: err.message })
  const wait = floodWaitSeconds(err)
  if (wait !== null) return postpone(task, wait + 60 + Math.random() * 600, `Telegram просит подождать ${wait} с`)
  const code = telegramErrorCode(err)
  const final = (code && FINAL_CODES.has(code)) || task.attempts >= MAX_ATTEMPTS
  if (final) return finish(task, 'failed', { error: errorText(err) })
  await q(`update boost_tasks set locked_at = null, error = $2, scheduled_at = now() + make_interval(secs => $3) where id = $1`, [task.id, errorText(err), 900 * task.attempts])
}

export async function runBoost(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  let done = 0
  const tz = await timezone()
  const mutual = await runMutualBoost(provider, { deadline: opts.deadline - 10_000 }).catch((err) => ({ errors: [`Взаимная раскачка: ${errorText(err)}`] }))
  errors.push(...mutual.errors)
  await planAll(tz).catch((err) => errors.push(`Раскачка: планирование — ${errorText(err)}`))
  for (let i = 0; i < 8 && Date.now() < opts.deadline; i++) {
    const task = await claim()
    if (!task) break
    try {
      await execute(provider, task, tz)
      done++
    } catch (err) {
      if (!(err instanceof Skip)) errors.push(`Раскачка (${task.action}): ${errorText(err)}`)
      await handleError(task, err)
    }
    await sleep(1500 + Math.random() * 3000)
  }
  return { done, errors }
}
