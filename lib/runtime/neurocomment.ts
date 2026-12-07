import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { SIMILARITY_LIMIT, textSimilarity } from '../neurocomment'
import { PipelineConfigError } from '../pipeline/process'
import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { isUkrainianPeer, isUkrainianText } from '../ukrainian'
import { aiProblem, loadAiConfig } from './ai-runner'
import { localDayStart } from './ai-usage'
import { errorText, floodWaitSeconds, logEvent, sleep, telegramErrorCode } from './events'
import { analyzeItems, generateItem, loadEnabledCampaigns, type NcSettings, ncCampaignLog, ncLog } from './neurocomment-pipeline'
import { notifyCommentFailed, notifyCommentSent } from './nc-monitor'
import type { ClientProvider } from './tg-client'
import { parseChatLink } from './tg-chats'

interface ChannelRow {
  id: ID
  link: string
  title: string
  telegram_id: string | null
  last_post_id: string | null
}

const SCAN_INTERVAL_SECONDS = 60
const POSTS_PER_SCAN = 20
const MAX_ATTEMPTS = 3
/** Commenting a day-old post looks like a bot catching up, so stale posts are dropped. */
const MAX_POST_AGE_HOURS = 24
/**
 * Time that must remain before the deadline to start each stage. Sized for the 25–60 s slice the serverless tick gives;
 * the previous 20/30/45 s left generation no room at all inside such a slice.
 */
const RESERVE_SCAN_MS = 8_000
const RESERVE_CHECK_MS = 15_000
const RESERVE_ANALYSIS_MS = 12_000
const RESERVE_GENERATION_MS = 15_000
const RESERVE_PUBLISH_MS = 5_000
// The project brief is ~4000 tokens of every analysis request and was paid for every ~4 posts; bigger batches amortize it.
const ANALYSES_PER_RUN = 15
/** Analysis runs once this many posts are queued… */
const ANALYSIS_MIN_BATCH = 12
/** …or the oldest queued post has waited this long, so a quiet channel is still commented on time. */
const ANALYSIS_MAX_WAIT_MS = 20 * 60_000
const GENERATIONS_PER_RUN = 4
const DISCUSSION_LIMIT = 15
/** Our comments are re-checked for a while after publishing: moderators usually delete within hours. */
const ALIVE_WINDOW_HOURS = 48
const ALIVE_RECHECK_MINUTES = 30
const ALIVE_BATCH = 40
/** Telegram's answer when the account is banned or muted in the discussion group, or lost access to it. */
const BAN_CODES: Record<string, string> = {
  USER_BANNED_IN_CHANNEL: 'аккаунт забанен в канале',
  CHANNEL_BANNED: 'аккаунт забанен в канале',
  CHAT_WRITE_FORBIDDEN: 'аккаунту запрещено писать в обсуждении',
  CHAT_RESTRICTED: 'аккаунт ограничен в обсуждении',
  CHAT_SEND_PLAIN_FORBIDDEN: 'в обсуждении запрещены текстовые сообщения',
  CHANNEL_PRIVATE: 'аккаунт потерял доступ к каналу (возможно, удалён или забанен)',
}

class NeurocommentError extends Error {}
/** The link can never work as a source (not a channel, a group): retrying every scan only fills the log. */
class NeurocommentUnusableChannelError extends NeurocommentError {}

const ACTIVE_ACCOUNTS_SQL = `select na.account_id from neurocomment_accounts na
  join telegram_accounts ta on ta.id = na.account_id
  where na.campaign_id = $1 and ta.status = 'active' and ta.session_encrypted is not null`

/** Telegram's answer when the account is not a member of a discussion group that only accepts comments from members. */
const JOIN_FIRST_CODES = new Set(['CHAT_GUEST_SEND_FORBIDDEN', 'CHAT_WRITE_FORBIDDEN'])

interface ActiveCampaign {
  s: NcSettings
  accounts: ID[]
}

function shuffle<T>(items: T[]) {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * One pass of the pipeline over every enabled project: scan watched channels for new posts → AI relevance analysis →
 * generation of variants with a quality check → publishing of approved comments from the project's accounts in turn.
 * Projects go in random order, so with a short slice a busy project can't starve the others.
 */
export async function runNeurocommenting(provider: ClientProvider, opts: { deadline: number; delayMs?: number }) {
  const result = { queued: 0, analyzed: 0, generated: 0, sent: 0, errors: [] as string[] }
  const active: ActiveCampaign[] = []
  for (const s of shuffle(await loadEnabledCampaigns())) {
    const accounts = (await q<{ account_id: ID }>(`${ACTIVE_ACCOUNTS_SQL} order by na.created_at`, [s.campaignId])).map((r) => r.account_id)
    if (accounts.length) active.push({ s, accounts })
  }
  if (!active.length) return result

  // Work abandoned by a crashed run goes back to the stage it was taken from.
  await q(`update neurocomment_comments set status = 'found', locked_at = null where status = 'analyzing' and locked_at < now() - interval '10 minutes'`)
  await q(`update neurocomment_comments set status = 'awaiting_generation', locked_at = null where status in ('generating', 'generated') and locked_at < now() - interval '10 minutes'`)
  await q(`update neurocomment_comments set status = 'approved', locked_at = null where status = 'sending' and locked_at < now() - interval '10 minutes'`)

  for (const { s, accounts } of active) {
    const channels = await q<ChannelRow>(
      `select id, link, title, telegram_id, last_post_id from neurocomment_channels
       where campaign_id = $2 and enabled and paused_at is null and (checked_at is null or checked_at < now() - make_interval(secs => $1))
       order by checked_at nulls first`,
      [SCAN_INTERVAL_SECONDS, s.campaignId],
    )
    for (const [i, ch] of channels.entries()) {
      if (Date.now() > opts.deadline - RESERVE_SCAN_MS) {
        result.errors.push(`Нейрокомментинг «${s.name}»: не хватило времени цикла, не проверено каналов: ${channels.length - i}`)
        break
      }
      try {
        result.queued += await scanChannel(provider, ownerFirst(accounts, await channelOwner(s.campaignId, ch.id)), ch, s)
      } catch (err) {
        const message = errorText(err)
        const wait = floodWaitSeconds(err)
        if (telegramErrorCode(err) === 'INVITE_REQUEST_SENT') {
          // The join request is already with the channel admins; retrying every minute only earns a FLOOD_WAIT.
          await q('update neurocomment_channels set last_error = $2, checked_at = now() where id = $1', [ch.id, 'Заявка на вступление отправлена — ждём одобрения админа'])
          await pauseChannel(ch.id, 'заявка на вступление отправлена, ждём одобрения админа канала', null)
          continue
        }
        if (telegramErrorCode(err) === 'CHANNEL_PRIVATE') {
          // Every account was removed or the channel went private; rescanning every 90 s only floods the log.
          const reason = 'канал стал приватным или аккаунты из него удалены (CHANNEL_PRIVATE) — проверьте ссылку и снимите паузу'
          await q('update neurocomment_channels set last_error = $2, checked_at = now() where id = $1', [ch.id, reason])
          await pauseChannel(ch.id, reason, null)
          await ncCampaignLog(s.campaignId, 'scan', 'warning', `Канал «${ch.title || ch.link}» поставлен на паузу: ${reason}`)
          continue
        }
        if (err instanceof NeurocommentUnusableChannelError) {
          await q('update neurocomment_channels set last_error = $2, checked_at = now() where id = $1', [ch.id, message])
          await pauseChannel(ch.id, message, null)
          continue
        }
        // Telegram asked to wait: the channel is not touched again before that time passes.
        await q('update neurocomment_channels set last_error = $2, checked_at = now() + make_interval(secs => $3) where id = $1', [ch.id, message, wait ?? 0])
        await ncCampaignLog(s.campaignId, 'scan', wait === null ? 'error' : 'warning', `Канал «${ch.title || ch.link}»: ${message}`)
        if (wait === null) result.errors.push(`Нейрокомментинг «${s.name}», канал ${ch.title || ch.link}: ${message}`)
      }
    }
  }

  const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
  const since = await localDayStart(settings?.timezone ?? 'UTC')

  const problem = aiProblem(await loadAiConfig())
  if (problem) {
    result.errors.push(`Нейрокомментинг: ${problem}`)
  } else {
    for (const { s, accounts } of active) {
      await dropUnpublishable(s, since)
      await runAiStages(provider, accounts, s, opts.deadline, since, result)
    }
  }

  // Moderation re-checks are housekeeping: they go after new work so they never take its time.
  for (const { s } of active) {
    if (Date.now() >= opts.deadline - RESERVE_CHECK_MS) break
    await checkPublished(provider, s).catch((err) => result.errors.push(`Нейрокомментинг «${s.name}», проверка опубликованного: ${errorText(err)}`))
  }

  // Round-robin: one comment per project per lap, until every queue is empty or time runs out.
  let pending = [...active]
  while (pending.length && Date.now() < opts.deadline - RESERVE_PUBLISH_MS) {
    const next: ActiveCampaign[] = []
    for (const c of pending) {
      if (Date.now() >= opts.deadline - RESERVE_PUBLISH_MS) break
      const job = await claimDue(c.s.campaignId)
      if (!job) continue
      next.push(c)
      const sent = await publish(provider, job, c.s, since).catch((err) => {
        result.errors.push(`Нейрокомментинг «${c.s.name}»: ${errorText(err)}`)
        return false
      })
      if (sent) result.sent++
      if (opts.delayMs) await sleep(opts.delayMs)
    }
    pending = next
  }
  return result
}

/** Statuses of comments that will most likely be published soon: they already take a slot of today's limits. */
const IN_FLIGHT = `('generating', 'generated', 'awaiting_approval', 'approved', 'sending')`

/**
 * Publishing re-checks these limits, but by then analysis, generation and the quality check are already paid for.
 * Posts that can never be published — too old, or their channel already got today's quota — are dropped before any AI call.
 */
async function dropUnpublishable(s: NcSettings, since: Date) {
  const stale = await q<{ id: ID }>(
    `update neurocomment_comments c set status = 'rejected', reject_reason = 'stale', error = $2, locked_at = null, updated_at = now()
     from neurocomment_channels ch
     where ch.id = c.channel_id and ch.campaign_id = $1 and c.status in ('found', 'relevant', 'awaiting_generation')
       and c.post_at < now() - make_interval(hours => $3)
     returning c.id`,
    [s.campaignId, `Пост старше ${MAX_POST_AGE_HOURS} ч — отброшен до генерации`, MAX_POST_AGE_HOURS],
  )
  let full: { id: ID }[] = []
  if (s.dailyLimitPerChannel > 0) {
    full = await q<{ id: ID }>(
      `update neurocomment_comments c set status = 'rejected', reject_reason = 'channel_limit', error = $2, locked_at = null, updated_at = now()
       from neurocomment_channels ch
       where ch.id = c.channel_id and ch.campaign_id = $1 and c.status in ('found', 'relevant', 'awaiting_generation')
         and (select count(*) from neurocomment_comments x where x.channel_id = c.channel_id and x.status = 'sent' and x.sent_at >= $3) >= $4
       returning c.id`,
      [s.campaignId, `Дневной лимит канала (${s.dailyLimitPerChannel}) уже выбран — пост отброшен без обращения к нейросети`, since, s.dailyLimitPerChannel],
    )
  }
  if (stale.length || full.length) {
    const parts = [full.length ? `лимит канала выбран: ${full.length}` : null, stale.length ? `устарели: ${stale.length}` : null].filter(Boolean)
    await ncCampaignLog(s.campaignId, 'system', 'info', `Отброшено постов без генерации — ${parts.join(', ')}`)
  }
}

async function runAiStages(
  provider: ClientProvider,
  accounts: ID[],
  s: NcSettings,
  deadline: number,
  since: Date,
  result: { analyzed: number; generated: number; errors: string[] },
) {
  // One request scores the whole batch: the long project brief is paid for once instead of once per post.
  // New posts trickle in one by one, so they wait until a batch builds up or the oldest has waited long enough.
  // A channel that already has today's quota covered by sent, queued and approved-for-generation posts can't use another
  // one: its new posts wait unanalyzed and are dropped as stale or over the limit later, for free.
  const analyzable = `c.status = 'found' and ch.campaign_id = $1 and ch.paused_at is null and ($2 <= 0 or
    (select count(*) from neurocomment_comments x where x.channel_id = c.channel_id and x.created_at >= $3
       and (x.status = 'sent' or x.status in ${IN_FLIGHT} or x.status in ('relevant', 'awaiting_generation'))) < $2)`
  const queue = await q1<{ n: number; oldest: Date | null }>(
    `select count(*)::int as n, min(c.created_at) as oldest from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
     where ${analyzable}`,
    [s.campaignId, s.dailyLimitPerChannel, since],
  )
  const batchReady = !!queue && queue.n > 0 && (queue.n >= ANALYSIS_MIN_BATCH || (queue.oldest !== null && Date.now() - queue.oldest.getTime() >= ANALYSIS_MAX_WAIT_MS))
  if (batchReady && Date.now() < deadline - RESERVE_ANALYSIS_MS) {
    const rows = await q<{ id: ID }>(
      `with job as (
         select c.id from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
         where ${analyzable} order by c.created_at for update of c skip locked limit $4)
       update neurocomment_comments c set status = 'analyzing', locked_at = now(), updated_at = now() from job where c.id = job.id returning c.id`,
      [s.campaignId, s.dailyLimitPerChannel, since, ANALYSES_PER_RUN],
    )
    if (rows.length) {
      try {
        result.analyzed += await analyzeItems(
          rows.map((r) => r.id),
          s,
        )
      } catch (err) {
        result.errors.push(`Нейрокомментинг, анализ: ${errorText(err)}`)
        if (err instanceof PipelineConfigError) return
      }
    }
  }

  for (let i = 0; i < GENERATIONS_PER_RUN && Date.now() < deadline - RESERVE_GENERATION_MS; i++) {
    const row = await q1<{ id: ID; channel_id: ID; post_id: string; link: string; title: string; telegram_id: string | null; last_post_id: string | null }>(
      `with job as (
         select c.id from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
         where c.status in ('relevant', 'awaiting_generation') and ch.campaign_id = $1 and ch.paused_at is null
           -- A channel whose today's quota is already taken by sent and queued comments waits instead of paying for texts
           -- that would be thrown away at publishing.
           and ($3 <= 0 or
             (select count(*) from neurocomment_comments x where x.channel_id = c.channel_id
                and ((x.status = 'sent' and x.sent_at >= $2) or (x.status in ${IN_FLIGHT} and x.created_at >= $2))) < $3)
           and ($4 <= 0 or ch.account_id is null or
             (select count(*) from neurocomment_comments x where x.account_id = ch.account_id and x.status = 'sent' and x.sent_at >= $2)
             + (select count(*) from neurocomment_comments x join neurocomment_channels o on o.id = x.channel_id
                where o.account_id = ch.account_id and x.status in ${IN_FLIGHT} and x.created_at >= $2) < $4)
         order by c.created_at desc for update of c skip locked limit 1)
       update neurocomment_comments c set status = 'generating', locked_at = now(), updated_at = now()
       from job, neurocomment_channels ch where c.id = job.id and ch.id = c.channel_id
       returning c.id, c.channel_id, c.post_id, ch.link, ch.title, ch.telegram_id, ch.last_post_id`,
      [s.campaignId, since, s.dailyLimitPerChannel, s.dailyLimitPerAccount],
    )
    if (!row) break
    if (s.analyzeDiscussion) await captureDiscussion(provider, ownerFirst(accounts, await channelOwner(s.campaignId, row.channel_id)), row)
    try {
      await generateItem(row.id, s, { by: 'system' })
      result.generated++
    } catch (err) {
      result.errors.push(`Нейрокомментинг, генерация: ${errorText(err)}`)
      if (err instanceof PipelineConfigError) return
    }
  }
}

/** Existing comments under the post, so the AI joins the conversation instead of repeating it. Best effort. */
async function captureDiscussion(provider: ClientProvider, accounts: ID[], row: { id: ID; channel_id: ID; post_id: string } & Omit<ChannelRow, 'id'>) {
  for (const accountId of accounts) {
    try {
      const { client } = await provider(accountId)
      const peer = await ensureChannel(client, accountId, { id: row.channel_id, link: row.link, title: row.title, telegram_id: row.telegram_id, last_post_id: row.last_post_id })
      const replies = await client.getMessages(peer, { replyTo: Number(row.post_id), limit: DISCUSSION_LIMIT })
      const texts = [...replies]
        .reverse()
        .map((m) => (m instanceof Api.Message ? (m.message ?? '').trim() : ''))
        .filter((t) => t.length > 0)
        .map((t) => t.slice(0, 500))
      await q('update neurocomment_comments set discussion = $2::jsonb where id = $1', [row.id, JSON.stringify(texts)])
      return
    } catch (err) {
      if (err instanceof NeurocommentError) break
    }
  }
}

/** The first account that can read the channel checks it; history is never back-filled, only posts after it was added. */
async function scanChannel(provider: ClientProvider, accounts: ID[], ch: ChannelRow, s: NcSettings) {
  let lastError: unknown = null
  const face = await q1<{ title: string | null; username: string | null }>('select title, username from neurocomment_channels where id = $1', [ch.id])
  if (isUkrainianPeer(face?.title, face?.username)) {
    await pauseUkrainianChannel(s.campaignId, ch.id, face?.title || ch.link)
    return 0
  }
  for (const accountId of accounts) {
    try {
      const { client } = await provider(accountId)
      const peer = await ensureChannel(client, accountId, ch)
      const fresh = await q1<{ telegram_id: string; last_post_id: string | null; title: string | null; username: string | null }>(
        'select telegram_id, last_post_id, title, username from neurocomment_channels where id = $1',
        [ch.id],
      )
      // The title is only known after the first resolve, so a channel added by bare link is checked again here.
      if (isUkrainianPeer(fresh?.title, fresh?.username)) {
        await pauseUkrainianChannel(s.campaignId, ch.id, fresh?.title || ch.link)
        return 0
      }
      const last = fresh?.last_post_id === null || fresh?.last_post_id === undefined ? null : Number(fresh.last_post_id)

      if (last === null) {
        const [top] = await client.getMessages(peer, { limit: 1 })
        await q('update neurocomment_channels set last_post_id = $2, checked_at = now(), last_error = null where id = $1', [ch.id, top?.id ?? 0])
        const title = (await q1<{ title: string }>('select title from neurocomment_channels where id = $1', [ch.id]))?.title || ch.link
        await ncCampaignLog(s.campaignId, 'scan', 'info', `Канал «${title}» подключён: комментируются только посты, опубликованные после этого момента`)
        return 0
      }

      const posts = await client.getMessages(peer, { minId: last, limit: POSTS_PER_SCAN })
      let queued = 0
      let top = last
      const where = ch.title || ch.link
      for (const msg of [...posts].reverse()) {
        if (!(msg instanceof Api.Message)) continue
        top = Math.max(top, msg.id)
        const text = msg.message?.trim() ?? ''
        // Albums arrive as several messages; only the captioned one carries the text, the rest are skipped quietly.
        if (!text && msg.groupedId) continue
        // Skips are logged: a post that silently never shows up in the queue looks like the pipeline is broken.
        const skip = !msg.replies?.comments
          ? 'под постом выключены комментарии'
          : !text
            ? 'в посте нет текста'
            : text.length < s.minPostLength
              ? `в посте ${text.length} симв., а минимум в настройках — ${s.minPostLength}`
              : null
        if (skip) {
          await ncCampaignLog(s.campaignId, 'scan', 'info', `Пост в «${where}» пропущен: ${skip}`, { postId: msg.id, preview: text.slice(0, 120) })
          continue
        }
        // Russian channels sometimes quote Ukrainian posts, so one such post is skipped without switching the channel off.
        if (isUkrainianText(text)) {
          await ncCampaignLog(s.campaignId, 'scan', 'info', `Пост в «${where}» пропущен: написан на украинском`, { postId: msg.id, preview: text.slice(0, 120) })
          continue
        }
        const delay = randomDelay(s.minDelaySeconds, s.maxDelaySeconds)
        const inserted = await q<{ id: ID }>(
          `insert into neurocomment_comments (channel_id, post_id, post_text, post_at, status, scheduled_at)
           values ($1, $2, $3, to_timestamp($4), 'found', now() + make_interval(secs => $5))
           on conflict (channel_id, post_id) do nothing returning id`,
          [ch.id, msg.id, text, msg.date, delay],
        )
        for (const r of inserted) await ncLog(r.id, 'scan', 'info', `Найден новый пост в «${where}»`)
        queued += inserted.length
      }
      await q('update neurocomment_channels set last_post_id = greatest(coalesce(last_post_id, 0), $2), checked_at = now(), last_error = null where id = $1', [ch.id, top])
      return queued
    } catch (err) {
      lastError = err
      // A channel without comments is the same for every account; no point in trying the others.
      if (err instanceof NeurocommentError) break
    }
  }
  throw lastError ?? new Error('Нет аккаунта, который может прочитать канал')
}

const UKRAINIAN_PAUSE_REASON = 'Украинский канал — комментарии туда не пишем'

/** Ukrainian channels are never commented: the channel is switched off and anything already queued under it is dropped. */
async function pauseUkrainianChannel(campaignId: ID, channelId: ID, title: string) {
  await q(
    `update neurocomment_channels set enabled = false, paused_at = now(), pause_reason = $2, last_error = $2 where id = $1 and enabled`,
    [channelId, UKRAINIAN_PAUSE_REASON],
  )
  await q(
    `update neurocomment_comments set status = 'rejected', reject_reason = $2, updated_at = now()
     where channel_id = $1 and status not in ('sending', 'sent', 'rejected', 'failed')`,
    [channelId, UKRAINIAN_PAUSE_REASON],
  )
  await ncCampaignLog(campaignId, 'scan', 'warning', `Канал «${title}» выключен: ${UKRAINIAN_PAUSE_REASON.toLowerCase()}`)
}

function randomDelay(min: number, max: number) {
  const lo = Math.max(0, Math.min(min, max))
  const hi = Math.max(min, max)
  return Math.round(lo + Math.random() * (hi - lo))
}

/** Resolves the channel for this account, joins it and its discussion group once, and returns the account's peer. */
async function ensureChannel(client: TelegramClient, accountId: ID, ch: ChannelRow): Promise<Api.InputPeerChannel> {
  const known = await q1<{ access_hash: string; telegram_id: string | null }>(
    `select m.access_hash, c.telegram_id from neurocomment_memberships m join neurocomment_channels c on c.id = m.channel_id
     where m.account_id = $1 and m.channel_id = $2`,
    [accountId, ch.id],
  )
  if (known?.telegram_id) return new Api.InputPeerChannel({ channelId: bigInt(known.telegram_id), accessHash: bigInt(known.access_hash) })

  const channel = await resolveAndJoin(client, ch.link)
      if (!channel.broadcast) throw new NeurocommentUnusableChannelError('Это группа, а не канал: нейрокомментинг работает только с каналами')
  const input = new Api.InputChannel({ channelId: channel.id, accessHash: channel.accessHash ?? bigInt.zero })

  const full = await client.invoke(new Api.channels.GetFullChannel({ channel: input }))
  const linkedId = full.fullChat instanceof Api.ChannelFull ? full.fullChat.linkedChatId : undefined
  if (!linkedId) throw new NeurocommentError('В канале выключены комментарии (нет группы обсуждения)')
  const group = full.chats.find((c): c is Api.Channel => c instanceof Api.Channel && c.id.eq(linkedId))
  // Many discussion groups only accept comments from members.
  if (group?.left && group.accessHash) {
    await client
      .invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: group.id, accessHash: group.accessHash }) }))
      .catch((err) => {
        if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
      })
  }

  await q(`update neurocomment_channels set telegram_id = $2, title = $3, username = $4, discussion_id = $5 where id = $1`, [
    ch.id,
    channel.id.toString(),
    channel.title,
    channel.username ?? null,
    linkedId.toString(),
  ])
  await q(
    `insert into neurocomment_memberships (account_id, channel_id, access_hash, discussion_access_hash) values ($1, $2, $3, $4)
     on conflict (account_id, channel_id) do update set access_hash = excluded.access_hash, discussion_access_hash = excluded.discussion_access_hash`,
    [accountId, ch.id, (channel.accessHash ?? bigInt.zero).toString(), group?.accessHash?.toString() ?? null],
  )
  return new Api.InputPeerChannel({ channelId: channel.id, accessHash: channel.accessHash ?? bigInt.zero })
}

/** The discussion group where our comments actually live; memberships created before it was stored resolve it once. */
async function discussionPeer(client: TelegramClient, accountId: ID, ch: ChannelRow): Promise<Api.InputPeerChannel> {
  const known = await q1<{ discussion_access_hash: string | null; discussion_id: string | null }>(
    `select m.discussion_access_hash, c.discussion_id from neurocomment_memberships m join neurocomment_channels c on c.id = m.channel_id
     where m.account_id = $1 and m.channel_id = $2`,
    [accountId, ch.id],
  )
  if (known?.discussion_access_hash && known.discussion_id) {
    return new Api.InputPeerChannel({ channelId: bigInt(known.discussion_id), accessHash: bigInt(known.discussion_access_hash) })
  }
  const peer = await ensureChannel(client, accountId, ch)
  const full = await client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }) }))
  const linkedId = full.fullChat instanceof Api.ChannelFull ? full.fullChat.linkedChatId : undefined
  const group = linkedId ? full.chats.find((c): c is Api.Channel => c instanceof Api.Channel && c.id.eq(linkedId)) : undefined
  if (!linkedId || !group?.accessHash) throw new NeurocommentError('В канале выключены комментарии (нет группы обсуждения)')
  await q('update neurocomment_channels set discussion_id = $2 where id = $1', [ch.id, linkedId.toString()])
  await q('update neurocomment_memberships set discussion_access_hash = $3 where account_id = $1 and channel_id = $2', [accountId, ch.id, group.accessHash.toString()])
  return new Api.InputPeerChannel({ channelId: group.id, accessHash: group.accessHash })
}

/**
 * Takes the channel out of rotation: no scanning, no AI spend, nothing published. Queued work for it is cancelled,
 * the channel shows up in the «paused» list until an operator resumes it.
 */
async function pauseChannel(channelId: ID, reason: string, accountId: ID | null) {
  const row = await q1<{ title: string; link: string; campaign_id: ID }>(
    'update neurocomment_channels set paused_at = now(), pause_reason = $2 where id = $1 and paused_at is null returning title, link, campaign_id',
    [channelId, reason.slice(0, 500)],
  )
  if (!row) return
  const where = row.title || row.link
  await q(
    `update neurocomment_comments set status = 'rejected', reject_reason = 'paused', error = $2, locked_at = null, updated_at = now()
     where channel_id = $1 and status in ('found', 'relevant', 'awaiting_generation', 'awaiting_approval', 'approved')`,
    [channelId, `Канал на автопаузе: ${reason}`],
  )
  await ncCampaignLog(row.campaign_id, 'system', 'warning', `Канал «${where}» поставлен на паузу: ${reason}`)
  await logEvent({ level: 'warning', type: 'neurocomment_error', accountId, summary: `Нейрокомментинг: канал «${where}» на автопаузе — ${reason}` })
}

/** Records the ban; with auto-pause on, the whole channel stops — another account would most likely be banned next. */
async function handleBan(channelId: ID, accountId: ID, code: string, s: NcSettings) {
  const why = BAN_CODES[code] ?? code
  await q('update neurocomment_memberships set banned_at = coalesce(banned_at, now()), ban_reason = $3 where account_id = $1 and channel_id = $2', [
    accountId,
    channelId,
    why,
  ])
  const name = (await q1<{ display_name: string }>('select display_name from telegram_accounts where id = $1', [accountId]))?.display_name ?? 'аккаунт'
  if (s.autoPause) await pauseChannel(channelId, `${name}: ${why}`, accountId)
  return why
}

/**
 * Re-reads our recent comments in the discussion groups. One that vanished was deleted by moderators —
 * after `pauseAfterDeletions` of them (since the last resume, within 7 days) the channel is paused.
 */
async function checkPublished(provider: ClientProvider, s: NcSettings) {
  const rows = await q<{ id: ID; channel_id: ID; account_id: ID; telegram_message_id: string } & Omit<ChannelRow, 'id'>>(
    `select c.id, c.channel_id, c.account_id, c.telegram_message_id::text, ch.link, ch.title, ch.telegram_id, ch.last_post_id
     from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
     where c.status = 'sent' and c.deleted_at is null and c.telegram_message_id is not null and c.account_id is not null
       and ch.paused_at is null and ch.campaign_id = $4
       and c.sent_at >= now() - make_interval(hours => $1) and c.sent_at < now() - interval '2 minutes'
       and (c.alive_checked_at is null or c.alive_checked_at < now() - make_interval(mins => $2))
     order by c.alive_checked_at nulls first, c.sent_at
     limit $3`,
    [ALIVE_WINDOW_HOURS, ALIVE_RECHECK_MINUTES, ALIVE_BATCH, s.campaignId],
  )
  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    const key = `${r.account_id}:${r.channel_id}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }

  for (const items of groups.values()) {
    const { account_id: accountId, channel_id: channelId } = items[0]
    const ids = items.map((i) => i.id)
    const ch: ChannelRow = { id: channelId, link: items[0].link, title: items[0].title, telegram_id: items[0].telegram_id, last_post_id: items[0].last_post_id }
    try {
      const { client } = await provider(accountId)
      const peer = await discussionPeer(client, accountId, ch)
      const found = await client.getMessages(peer, { ids: items.map((i) => Number(i.telegram_message_id)) })
      const alive = new Set([...found].filter((m): m is Api.Message => m instanceof Api.Message).map((m) => m.id))
      const deleted = items.filter((i) => !alive.has(Number(i.telegram_message_id)))
      await q('update neurocomment_comments set alive_checked_at = now() where id = any($1::uuid[])', [ids])
      if (!deleted.length) continue
      await q('update neurocomment_comments set deleted_at = now() where id = any($1::uuid[])', [deleted.map((d) => d.id)])
      for (const d of deleted) await ncLog(d.id, 'publish', 'warning', `Комментарий удалён в обсуждении «${ch.title || ch.link}»`)

      const count = await q1<{ n: number }>(
        `select count(*)::int as n from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
         where c.channel_id = $1 and c.deleted_at >= greatest(now() - interval '7 days', coalesce(ch.resumed_at, '-infinity'))`,
        [channelId],
      )
      const n = count?.n ?? 0
      if (s.autoPause && n >= s.pauseAfterDeletions) {
        await pauseChannel(channelId, n === 1 ? 'модераторы удалили наш комментарий' : `модераторы удалили наши комментарии (${n} за 7 дней)`, accountId)
      }
    } catch (err) {
      await q('update neurocomment_comments set alive_checked_at = now() where id = any($1::uuid[])', [ids])
      const code = telegramErrorCode(err)
      if (code && BAN_CODES[code]) await handleBan(channelId, accountId, code, s)
    }
  }
}

async function resolveAndJoin(client: TelegramClient, link: string): Promise<Api.Channel> {
  const target = parseChatLink(link)
  if (target.kind === 'username') {
    const entity = await client.getEntity(target.value)
    if (!(entity instanceof Api.Channel)) throw new NeurocommentUnusableChannelError('По ссылке не канал')
    if (entity.left && entity.accessHash) {
      await client.invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash }) }))
    }
    return entity
  }
  const invite = await client.invoke(new Api.messages.CheckChatInvite({ hash: target.value }))
  if (invite instanceof Api.ChatInviteAlready && invite.chat instanceof Api.Channel) return invite.chat
  const updates = await client.invoke(new Api.messages.ImportChatInvite({ hash: target.value }))
  const chats = 'chats' in updates ? updates.chats : []
  const channel = chats.find((c): c is Api.Channel => c instanceof Api.Channel)
  if (!channel) throw new NeurocommentError('Не удалось вступить в канал по приглашению')
  return channel
}

interface Job {
  id: ID
  channel_id: ID
  post_id: string
  post_at: Date | null
  account_id: ID | null
  comment_text: string | null
  attempts: number
  link: string
  title: string
  telegram_id: string | null
  last_post_id: string | null
}

/** Only approved comments are published — by a human in moderation mode, by the quality rules in auto mode. */
async function claimDue(campaignId: ID) {
  return q1<Job>(
    `with job as (
       select c.id from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
       where c.status = 'approved' and c.scheduled_at <= now() and ch.paused_at is null and ch.campaign_id = $1
       order by c.scheduled_at for update of c skip locked limit 1)
     update neurocomment_comments c set status = 'sending', attempts = c.attempts + 1, locked_at = now(), updated_at = now()
     from job, neurocomment_channels ch
     where c.id = job.id and ch.id = c.channel_id
     returning c.id, c.channel_id, c.post_id, c.post_at, c.account_id, c.comment_text, c.attempts,
               ch.link, ch.title, ch.telegram_id, ch.last_post_id`,
    [campaignId],
  )
}

const NOT_BANNED_IN_CHANNEL = `not exists (select 1 from neurocomment_memberships m where m.account_id = na.account_id and m.channel_id = $2 and m.banned_at is not null)`

/**
 * Every channel belongs to exactly one account, and only that account comments there: the same set of faces under
 * every post of one channel is what gives a network away. A channel without a usable owner (new, its owner left the
 * project, lost the session or got banned there) goes to the account that owns the fewest channels; the same Telegram
 * channel added to several projects stays with one account.
 */
async function channelOwner(campaignId: ID, channelId: ID): Promise<ID | null> {
  const current = await q1<{ account_id: ID }>(
    `${ACTIVE_ACCOUNTS_SQL} and na.account_id = (select account_id from neurocomment_channels where id = $2) and ${NOT_BANNED_IN_CHANNEL}`,
    [campaignId, channelId],
  )
  if (current) return current.account_id
  const next = await q1<{ account_id: ID }>(
    `${ACTIVE_ACCOUNTS_SQL} and ${NOT_BANNED_IN_CHANNEL}
     order by exists (select 1 from neurocomment_channels me join neurocomment_channels o on o.telegram_id = me.telegram_id and o.id <> me.id
                      where me.id = $2 and o.account_id = na.account_id) desc,
              (select count(*) from neurocomment_channels o where o.account_id = na.account_id and o.enabled and o.id <> $2) asc,
              na.last_used_at nulls first, na.created_at
     limit 1`,
    [campaignId, channelId],
  )
  if (!next) return null
  await q('update neurocomment_channels set account_id = $2 where id = $1', [channelId, next.account_id])
  return next.account_id
}

function ownerFirst(accounts: ID[], owner: ID | null) {
  return owner ? [owner, ...accounts.filter((a) => a !== owner)] : accounts
}

/**
 * The daily limit counts an account's comments across every project: Telegram sees one account, not our projects.
 * last_used_at is written to all of the account's rows, so a cooldown in one project holds in the others too.
 */
async function accountReady(accountId: ID, campaignId: ID, limit: number, since: Date) {
  const row = await q1<{ ok: boolean }>(
    `select (select count(*) from neurocomment_comments c where c.account_id = $1 and c.status = 'sent' and c.sent_at >= $3) < $4
        and exists (select 1 from neurocomment_accounts na where na.account_id = $1 and na.campaign_id = $2 and (na.last_used_at is null or na.last_used_at <= now())) as ok`,
    [accountId, campaignId, since, limit],
  )
  return Boolean(row?.ok)
}

/**
 * Memberships stored before the discussion group was joined automatically (or a group that started requiring membership
 * later) end up with «write forbidden». Joining the group and retrying once tells that apart from a real ban.
 */
async function joinDiscussion(client: TelegramClient, peer: Api.InputPeerChannel, accountId: ID, channelId: ID) {
  const full = await client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }) }))
  const linkedId = full.fullChat instanceof Api.ChannelFull ? full.fullChat.linkedChatId : undefined
  const group = linkedId ? full.chats.find((c): c is Api.Channel => c instanceof Api.Channel && c.id.eq(linkedId)) : undefined
  if (!group?.accessHash) return false
  await client
    .invoke(new Api.channels.JoinChannel({ channel: new Api.InputChannel({ channelId: group.id, accessHash: group.accessHash }) }))
    .catch((err) => {
      if (telegramErrorCode(err) !== 'USER_ALREADY_PARTICIPANT') throw err
    })
  await q('update neurocomment_memberships set discussion_access_hash = $3 where account_id = $1 and channel_id = $2', [accountId, channelId, group.accessHash.toString()])
  return true
}

async function reject(job: Job, reason: string, message: string) {
  await q(`update neurocomment_comments set status = 'rejected', reject_reason = $2, error = $3, locked_at = null, updated_at = now() where id = $1`, [job.id, reason, message])
  await ncLog(job.id, 'publish', 'warning', message)
}

/**
 * A reworded copy of an earlier comment is a bot fingerprint. The variant is marked failed with that note, so the next
 * generation round sees it and writes something different; past the regeneration budget the comment is dropped.
 */
async function resendToGeneration(job: Job, s: NcSettings, percent: number) {
  const issue = `Слишком похоже на уже опубликованный комментарий (${percent}% совпадения) — нужна другая мысль и другие слова`
  const row = await q1<{ regenerations: number; selected_variant_id: ID | null }>('select regenerations, selected_variant_id from neurocomment_comments where id = $1', [job.id])
  if (row?.selected_variant_id) {
    await q(
      `update neurocomment_variants set passed = false,
         quality = jsonb_set(coalesce(quality, '{}'::jsonb), '{issues}', coalesce(quality->'issues', '[]'::jsonb) || to_jsonb($2::text))
       where id = $1`,
      [row.selected_variant_id, issue],
    )
  }
  if ((row?.regenerations ?? 0) < s.maxRegenerations) {
    await q(
      `update neurocomment_comments set status = 'awaiting_generation', attempts = attempts - 1, comment_text = null, selected_variant_id = null,
         locked_at = null, error = $2, updated_at = now() where id = $1`,
      [job.id, issue],
    )
    await ncLog(job.id, 'quality', 'warning', `${issue}. Отправлено на повторную генерацию`)
  } else {
    await reject(job, 'similar', issue)
  }
}

async function publish(provider: ClientProvider, job: Job, s: NcSettings, since: Date) {
  const where = job.title || job.link
  if (job.post_at && Date.now() - job.post_at.getTime() > MAX_POST_AGE_HOURS * 3600_000) {
    await reject(job, 'stale', `Пост старше ${MAX_POST_AGE_HOURS} ч — публикация отменена`)
    return false
  }
  const text = job.comment_text?.trim()
  if (!text) {
    await reject(job, 'quality', 'Нет текста комм��нтария для публикации')
    return false
  }
  if (s.dailyLimitPerChannel > 0) {
    const today = await q1<{ n: number }>(`select count(*)::int as n from neurocomment_comments where channel_id = $1 and status = 'sent' and sent_at >= $2`, [
      job.channel_id,
      since,
    ])
    if ((today?.n ?? 0) >= s.dailyLimitPerChannel) {
      await reject(job, 'channel_limit', `В «${where}» сегодня уже ${today?.n} наших комментариев — лимит канала ${s.dailyLimitPerChannel}`)
      return false
    }
  }

  const recent = await q<{ comment_text: string }>(
    `select comment_text from neurocomment_comments where id <> $1 and status = 'sent' and comment_text is not null and sent_at > now() - interval '30 days'
     order by sent_at desc limit 300`,
    [job.id],
  )
  const closest = recent.reduce((best, r) => Math.max(best, textSimilarity(text, r.comment_text)), 0)
  if (closest >= SIMILARITY_LIMIT) {
    await resendToGeneration(job, s, Math.round(closest * 100))
    return false
  }

  const accountId = await channelOwner(s.campaignId, job.channel_id)
  if (!accountId || !(await accountReady(accountId, s.campaignId, s.dailyLimitPerAccount, since))) {
    // The channel's account hit its daily limit or is cooling down: wait for it rather than send someone else here.
    await q(
      `update neurocomment_comments set status = 'approved', attempts = attempts - 1, locked_at = null, scheduled_at = now() + interval '30 minutes', error = $2 where id = $1`,
      [
        job.id,
        accountId
          ? 'Аккаунт этого канала достиг дневного лимита или ждёт после ограничения Telegram — другие аккаунты сюда не пишут'
          : 'Нет аккаунта, который может писать в этот канал',
      ],
    )
    return false
  }

  try {
    const { client } = await provider(accountId)
    const peer = await ensureChannel(client, accountId, { id: job.channel_id, link: job.link, title: job.title, telegram_id: job.telegram_id, last_post_id: job.last_post_id })

    const [post] = await client.getMessages(peer, { ids: [Number(job.post_id)] })
    if (!(post instanceof Api.Message)) {
      await reject(job, 'unavailable', 'Пост удалён или недоступен')
      return false
    }
    if (!post.replies?.comments) {
      await reject(job, 'unavailable', 'Под постом закрыты комментарии')
      return false
    }

    const send = () => client.sendMessage(peer, { message: text, commentTo: Number(job.post_id), linkPreview: false })
    let sent: Awaited<ReturnType<typeof send>>
    try {
      sent = await send()
    } catch (err) {
      const code = telegramErrorCode(err)
      if (!code || !JOIN_FIRST_CODES.has(code) || !(await joinDiscussion(client, peer, accountId, job.channel_id))) throw err
      await ncLog(job.id, 'publish', 'info', `Аккаунт не состоял в группе обсуждения «${where}» — вступил и пробует снова`)
      sent = await send()
    }
    await q(
      `update neurocomment_comments set status = 'sent', account_id = $2, sent_at = now(), telegram_message_id = $3, error = null, locked_at = null, updated_at = now() where id = $1`,
      [job.id, accountId, sent?.id ?? null],
    )
    await q('update neurocomment_accounts set last_used_at = now() where account_id = $1', [accountId])
    await ncLog(job.id, 'publish', 'info', `Опубликовано в обсуждении «${where}»`)
    await logEvent({ level: 'info', type: 'neurocomment_sent', accountId, summary: `Комментарий под постом в «${where}»`, details: { postId: Number(job.post_id), text } })
    await notifyCommentSent(job.id, client)
    return true
  } catch (err) {
    const wait = floodWaitSeconds(err)
    const message = errorText(err)
    if (wait !== null) {
      await q(
        `update neurocomment_comments set status = 'approved', attempts = attempts - 1, locked_at = null, scheduled_at = now() + make_interval(secs => $2), error = $3 where id = $1`,
        [job.id, wait + 5, `Telegram попросил подождать ${wait} с`],
      )
      // The account is cooling down, so the next comment goes to someone else first.
      await q('update neurocomment_accounts set last_used_at = now() + make_interval(secs => $2) where account_id = $1', [accountId, wait])
      await ncLog(job.id, 'publish', 'warning', `Ограничение Telegram: пауза ${wait} с, публикация перенесена`)
      return false
    }
    const code = telegramErrorCode(err)
    if (code && BAN_CODES[code]) {
      const why = await handleBan(job.channel_id, accountId, code, s)
      await q('update neurocomment_accounts set last_used_at = now() where account_id = $1', [accountId])
      if (s.autoPause) {
        await reject(job, 'paused', `Не опубликовано: ${why}. Канал поставлен на паузу`)
      } else {
        // Without auto-pause the comment goes to an account that is not banned there.
        await q(
          `update neurocomment_comments set status = 'approved', attempts = attempts - 1, account_id = null, locked_at = null,
             scheduled_at = now() + interval '5 minutes', error = $2, updated_at = now() where id = $1`,
          [job.id, `Аккаунт исключён для этого канала: ${why}`],
        )
        await ncLog(job.id, 'publish', 'warning', `Аккаунт исключён для «${where}»: ${why}. Попробует другой аккаунт`)
      }
      return false
    }
    const final = err instanceof NeurocommentError || job.attempts >= MAX_ATTEMPTS
    // The next attempt rotates to another account: this one may be banned in the discussion group.
    await q(
      `update neurocomment_comments set status = $2, account_id = null, error = $3, locked_at = null, scheduled_at = now() + interval '5 minutes', updated_at = now() where id = $1`,
      [job.id, final ? 'failed' : 'approved', message],
    )
    await q('update neurocomment_accounts set last_used_at = now() where account_id = $1', [accountId])
    await ncLog(job.id, 'publish', final ? 'error' : 'warning', final ? `Не опубликовано: ${message}` : `Попытка ${job.attempts} не удалась: ${message}`)
    if (final) {
      await logEvent({ level: 'warning', type: 'neurocomment_error', accountId, summary: `Комментарий в «${where}» не отправлен: ${message}` })
      await notifyCommentFailed(job.id, accountId, provider)
    }
    return false
  }
}
