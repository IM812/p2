import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { CustomFile } from 'telegram/client/uploads'
import { generateRandomBigInt } from 'telegram/Helpers'
import { q } from '../server/db'
import { errorText, floodWaitSeconds, sleep, telegramErrorCode } from './events'
import type { ClientProvider } from './tg-client'

/** How often each source channel is read for new posts. */
const CHECK_EVERY = `interval '2 minutes'`
/** An account without its own channel is looked up again after this long. */
const RESOLVE_EVERY = `interval '30 minutes'`
const MAX_ATTEMPTS = 3
const POSTS_PER_CHECK = 30
const SENDS_PER_RUN = 12
const ELIGIBLE_SQL = `a.status = 'active' and a.session_encrypted is not null`

interface SourceRow {
  id: string
  username: string
  drop_author: boolean
  spread_minutes: number
  channel_title: string
  backfill: number
  last_post_id: string | null
}

interface MemberRow {
  account_id: string
  account_username: string | null
  create_requested: boolean
  source_id: string
  username: string
  channel_title: string
}

interface DueRow {
  id: string
  account_id: string
  source_id: string
  post_ids: string[]
  attempts: number
  username: string
  drop_author: boolean
  channel_id: string | null
  channel_access_hash: string | null
}

const rand = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1))

async function withClient<T>(provider: ClientProvider, accountId: string, fn: (client: TelegramClient) => Promise<T>) {
  const handle = await provider(accountId)
  try {
    return await fn(handle.client)
  } finally {
    await handle.release()
  }
}

/** Posts newest-last; an album (same groupedId) becomes one unit so it is forwarded together. */
function toUnits(messages: Api.Message[]) {
  const units = new Map<string, Api.Message[]>()
  for (const m of [...messages].sort((a, b) => a.id - b.id)) {
    const key = m.groupedId ? `g${m.groupedId.toString()}` : `m${m.id}`
    units.set(key, [...(units.get(key) ?? []), m])
  }
  return [...units.values()]
}

const previewOf = (unit: Api.Message[]) => {
  const text = unit.map((m) => m.message?.trim()).find(Boolean)
  if (text) return text.slice(0, 280)
  return unit.some((m) => m.media) ? (unit.length > 1 ? `Альбом · ${unit.length} шт.` : 'Медиа без подписи') : null
}

/**
 * Reads new posts of one source and spreads them over every account that has its own channel. The first check
 * takes only the newest `backfill` posts, so adding a source never dumps its whole history into the channels.
 */
async function planSource(provider: ClientProvider, s: SourceRow) {
  const readers = await q<{ account_id: string }>(
    `select ra.account_id from repost_accounts ra join telegram_accounts a on a.id = ra.account_id
      where ra.source_id = $1 and ${ELIGIBLE_SQL} order by random() limit 3`,
    [s.id],
  )
  if (!readers.length) {
    await q(`update repost_sources set checked_at = now(), last_error = 'Нет активных аккаунтов для чтения источника' where id = $1`, [s.id])
    return 0
  }
  let lastErr: unknown = null
  for (const { account_id } of readers) {
    try {
      const { title, posts } = await withClient(provider, account_id, async (client) => {
        const entity = await client.getEntity(s.username)
        if (!(entity instanceof Api.Channel)) throw new Error(`@${s.username} — не канал`)
        const messages = await client.getMessages(entity, { limit: POSTS_PER_CHECK })
        return { title: entity.title, posts: messages.filter((m): m is Api.Message => m instanceof Api.Message && !m.action) }
      })
      return await schedule(s, title, posts)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr
}

async function schedule(s: SourceRow, title: string, posts: Api.Message[]) {
  const last = s.last_post_id === null ? null : Number(s.last_post_id)
  const newest = posts.reduce((max, m) => Math.max(max, m.id), last ?? 0)
  let units = toUnits(last === null ? posts : posts.filter((m) => m.id > last))
  if (last === null) units = s.backfill ? units.slice(-s.backfill) : []

  const members = await q<{ account_id: string }>(
    `select ra.account_id from repost_accounts ra join telegram_accounts a on a.id = ra.account_id
      where ra.source_id = $1 and ra.channel_id is not null and ${ELIGIBLE_SQL}`,
    [s.id],
  )
  // The starting point is fixed only once some channel can receive the backfill; otherwise it would be skipped.
  if (last === null && !members.length) {
    await q(`update repost_sources set title = $2, checked_at = now(), last_error = null where id = $1`, [s.id, title])
    return 0
  }
  let planned = 0
  if (units.length) {
    for (const { account_id } of members) {
      // Every account starts at its own moment; later posts keep their order inside one channel.
      let at = Date.now() + rand(0, s.spread_minutes * 60) * 1000
      for (const unit of units) {
        const ids = unit.map((m) => m.id)
        const r = await q(
          `insert into repost_posts (source_id, account_id, post_ids, first_post_id, preview, scheduled_at)
           values ($1, $2, $3::bigint[], $4, $5, $6) on conflict (source_id, account_id, first_post_id) do nothing returning id`,
          [s.id, account_id, ids, ids[0], previewOf(unit), new Date(at)],
        )
        planned += r.length
        at += rand(45, 120) * 1000
      }
    }
  }
  await q(`update repost_sources set title = $2, last_post_id = $3, checked_at = now(), last_error = null, updated_at = now() where id = $1`, [
    s.id,
    title,
    newest || null,
  ])
  return planned
}

/** Fits Telegram's username rules: 5–32 chars, letters/digits/underscore, starts with a letter. */
function usernameCandidates(source: string, account: string | null) {
  const base = source.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16) || 'channel'
  const slug = (account ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 12)
  const list = [slug && `${base}_${slug}`, `${base}_${rand(100, 999)}`, `${base}_help_${rand(1000, 9999)}`, `${base}_${slug || 'ch'}${rand(10, 99)}`]
  return list.filter((u): u is string => !!u && /^[a-z]\w{4,31}$/.test(u))
}

async function findOwnChannel(client: TelegramClient, title: string) {
  const admined = await client.invoke(new Api.channels.GetAdminedPublicChannels({}))
  const own = admined.chats.filter((c): c is Api.Channel => c instanceof Api.Channel && !!c.creator && c.broadcast === true)
  return own.find((c) => c.title.trim().toLowerCase() === title.trim().toLowerCase()) ?? null
}

/** Creates the channel with the source's description and avatar, gives it a public address and puts it in the profile header. */
async function createOwnChannel(client: TelegramClient, m: MemberRow) {
  const source = await client.getEntity(m.username)
  if (!(source instanceof Api.Channel)) throw new Error(`@${m.username} — не канал`)
  const full = await client.invoke(new Api.channels.GetFullChannel({ channel: source }))
  const about = (full.fullChat as Api.ChannelFull).about?.slice(0, 255) ?? ''
  const res = (await client.invoke(new Api.channels.CreateChannel({ broadcast: true, title: m.channel_title, about }))) as Api.Updates
  const channel = res.chats.find((c): c is Api.Channel => c instanceof Api.Channel)
  if (!channel) throw new Error('Канал создан, но Telegram не вернул его в ответе')
  const input = new Api.InputChannel({ channelId: channel.id, accessHash: channel.accessHash! })

  await sleep(rand(1500, 3000))
  try {
    const photo = await client.downloadProfilePhoto(source, { isBig: true })
    if (Buffer.isBuffer(photo) && photo.length) {
      const file = await client.uploadFile({ file: new CustomFile('avatar.jpg', photo.length, '', photo), workers: 1 })
      await client.invoke(new Api.channels.EditPhoto({ channel: input, photo: new Api.InputChatUploadedPhoto({ file }) }))
    }
  } catch (err) {
    console.error(`[repost] аватар канала для ${m.account_id}:`, errorText(err))
  }

  let username: string | null = null
  for (const candidate of usernameCandidates(m.username, m.account_username)) {
    await sleep(rand(800, 1600))
    const free = await client.invoke(new Api.channels.CheckUsername({ channel: input, username: candidate })).catch(() => false)
    if (!free) continue
    await client.invoke(new Api.channels.UpdateUsername({ channel: input, username: candidate }))
    username = candidate
    break
  }
  await sleep(rand(1000, 2000))
  await client.invoke(new Api.account.UpdatePersonalChannel({ channel: input })).catch((err) => console.error('[repost] канал в шапку профиля:', errorText(err)))
  return { channel, username }
}

/** Finds each new member's own channel, or creates it when the panel asked to. A few accounts per run. */
async function prepareChannels(provider: ClientProvider, deadline: number, errors: string[]) {
  const backfillMember = async (sourceId: string, accountId: string) => {
    // A channel found after the source's first check still gets its latest posts, in their original order.
    await q(
      `with s as materialized (select backfill, random() * spread_minutes * 60 as start from repost_sources where id = $1),
            units as (
              select distinct on (p.first_post_id) p.post_ids, p.first_post_id, p.preview
                from repost_posts p where p.source_id = $1
               order by p.first_post_id desc, p.created_at
               limit (select backfill from s)
            )
       insert into repost_posts (source_id, account_id, post_ids, first_post_id, preview, scheduled_at)
       select $1, $2, u.post_ids, u.first_post_id, u.preview,
              now() + make_interval(secs => (select start from s) + (row_number() over (order by u.first_post_id)) * 75)
         from units u
       on conflict (source_id, account_id, first_post_id) do nothing`,
      [sourceId, accountId],
    )
  }
  const pending = await q<MemberRow>(
    `select ra.account_id, a.username as account_username, ra.create_requested, s.id as source_id, s.username, s.channel_title
       from repost_accounts ra join repost_sources s on s.id = ra.source_id join telegram_accounts a on a.id = ra.account_id
      where s.enabled and ${ELIGIBLE_SQL} and ra.channel_id is null
        and (ra.create_requested or ra.checked_at is null or ra.checked_at < now() - ${RESOLVE_EVERY})
      order by ra.create_requested desc, ra.checked_at nulls first limit 3`,
  )
  for (const m of pending) {
    if (Date.now() > deadline) break
    try {
      const found = await withClient(provider, m.account_id, async (client) => {
        const existing = await findOwnChannel(client, m.channel_title)
        if (existing) return { channel: existing, username: existing.username ?? null }
        if (!m.create_requested) return null
        return createOwnChannel(client, m)
      })
      if (!found) {
        await q(`update repost_accounts set checked_at = now(), error = $3 where source_id = $1 and account_id = $2`, [
          m.source_id,
          m.account_id,
          `Нет своего публичного канала «${m.channel_title}» — создайте его кнопкой «Создать канал»`,
        ])
        continue
      }
      await q(
        `update repost_accounts set channel_id = $3, channel_access_hash = $4, channel_username = $5, channel_title = $6,
                create_requested = false, error = null, checked_at = now()
          where source_id = $1 and account_id = $2`,
        [m.source_id, m.account_id, found.channel.id.toString(), found.channel.accessHash?.toString() ?? null, found.username, found.channel.title],
      )
      await backfillMember(m.source_id, m.account_id)
    } catch (err) {
      const wait = floodWaitSeconds(err)
      const text = wait ? `Telegram просит подождать ${wait} с, повторю позже` : errorText(err)
      errors.push(`канал аккаунта ${m.account_id}: ${text}`)
      await q(`update repost_accounts set checked_at = now(), error = $3 where source_id = $1 and account_id = $2`, [m.source_id, m.account_id, text])
    }
  }
}

const FATAL: Record<string, string> = {
  CHAT_FORWARDS_RESTRICTED: 'В канале-источнике запрещена пересылка постов',
  MESSAGE_ID_INVALID: 'Пост удалён в канале-источнике',
  MESSAGE_IDS_EMPTY: 'Пост удалён в канале-источнике',
}
const CHANNEL_LOST = new Set(['CHANNEL_INVALID', 'CHANNEL_PRIVATE', 'CHAT_ADMIN_REQUIRED', 'CHAT_WRITE_FORBIDDEN', 'PEER_ID_INVALID'])

async function sendOne(provider: ClientProvider, row: DueRow) {
  if (!row.channel_id || !row.channel_access_hash) throw Object.assign(new Error('Канал аккаунта не найден'), { errorMessage: 'CHANNEL_INVALID' })
  const ids = row.post_ids.map(Number)
  await withClient(provider, row.account_id, async (client) => {
    const fromPeer = await client.getInputEntity(row.username)
    const toPeer = new Api.InputPeerChannel({ channelId: bigInt(row.channel_id!), accessHash: bigInt(row.channel_access_hash!) })
    await client.invoke(new Api.messages.ForwardMessages({ fromPeer, toPeer, id: ids, randomId: ids.map(() => generateRandomBigInt()), dropAuthor: row.drop_author }))
  })
}

async function sendDue(provider: ClientProvider, deadline: number, errors: string[]) {
  // A worker restart in the middle of a send leaves the row claimed; it goes back to the queue.
  await q(`update repost_posts set status = 'scheduled' where status = 'sending' and scheduled_at < now() - interval '10 minutes'`)
  const due = await q<DueRow>(
    `with picked as (
       select distinct on (p.account_id) p.id from repost_posts p
         join repost_sources s on s.id = p.source_id and s.enabled
         join telegram_accounts a on a.id = p.account_id
        where p.status = 'scheduled' and p.scheduled_at <= now() and ${ELIGIBLE_SQL}
        order by p.account_id, p.scheduled_at
        limit ${SENDS_PER_RUN}
     )
     update repost_posts p set status = 'sending', attempts = p.attempts + 1
       from picked, repost_sources s, repost_accounts ra
      where p.id = picked.id and s.id = p.source_id and ra.source_id = p.source_id and ra.account_id = p.account_id and p.status = 'scheduled'
      returning p.id, p.account_id, p.source_id, p.post_ids::text[] as post_ids, p.attempts, s.username, s.drop_author, ra.channel_id, ra.channel_access_hash`,
  )
  let sent = 0
  for (const row of due) {
    if (Date.now() > deadline) {
      await q(`update repost_posts set status = 'scheduled', attempts = attempts - 1 where id = $1`, [row.id])
      continue
    }
    try {
      await sendOne(provider, row)
      await q(`update repost_posts set status = 'done', done_at = now(), error = null where id = $1`, [row.id])
      sent++
    } catch (err) {
      const code = telegramErrorCode(err) ?? ''
      const wait = floodWaitSeconds(err)
      if (wait) {
        await q(`update repost_posts set status = 'scheduled', attempts = attempts - 1, scheduled_at = now() + make_interval(secs => $2), error = $3 where id = $1`, [
          row.id,
          wait + rand(5, 60),
          `Telegram просит подождать ${wait} с`,
        ])
      } else if (FATAL[code]) {
        await q(`update repost_posts set status = $2, done_at = now(), error = $3 where id = $1`, [row.id, code.startsWith('MESSAGE_ID') ? 'cancelled' : 'failed', FATAL[code]])
      } else {
        if (CHANNEL_LOST.has(code)) {
          // The channel was deleted or the account lost rights: look it up again before the next attempt.
          await q(`update repost_accounts set channel_id = null, channel_access_hash = null, checked_at = null, error = $3 where source_id = $1 and account_id = $2`, [
            row.source_id,
            row.account_id,
            `Нет доступа к своему каналу: ${code}`,
          ])
        }
        const final = row.attempts >= MAX_ATTEMPTS
        await q(`update repost_posts set status = $2, scheduled_at = now() + interval '10 minutes', error = $3, done_at = case when $2 = 'failed' then now() end where id = $1`, [
          row.id,
          final ? 'failed' : 'scheduled',
          errorText(err),
        ])
        errors.push(`репост ${row.id}: ${errorText(err)}`)
      }
    }
    await sleep(rand(1500, 4000))
  }
  return sent
}

/** One worker cycle: read sources, set up channels of new members, forward what is due. */
export async function runChannelRepost(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  let planned = 0
  await prepareChannels(provider, opts.deadline, errors)
  const sources = await q<SourceRow>(
    `select id, username, drop_author, spread_minutes, channel_title, backfill, last_post_id::text as last_post_id
       from repost_sources where enabled and (checked_at is null or checked_at < now() - ${CHECK_EVERY})`,
  )
  for (const s of sources) {
    if (Date.now() > opts.deadline) break
    try {
      planned += await planSource(provider, s)
    } catch (err) {
      const wait = floodWaitSeconds(err)
      const text = wait ? `Telegram просит подождать ${wait} с` : errorText(err)
      errors.push(`источник @${s.username}: ${text}`)
      await q(`update repost_sources set checked_at = now(), last_error = $2 where id = $1`, [s.id, text])
    }
  }
  const sent = await sendDue(provider, opts.deadline, errors)
  return { planned, sent, errors }
}
