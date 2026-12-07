import 'server-only'
import { DEFAULT_REPOST_CHANNEL_TITLE, type RepostApi, type RepostMember, type RepostPost, type RepostSource, type RepostStatus } from '../api/repost'
import { ServiceError } from '../api/service'
import { parseChatLink } from '../chat-link'
import type { ID } from '../types'
import { q, q1 } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STATUSES: RepostStatus[] = ['scheduled', 'sending', 'done', 'failed', 'cancelled']
const ISO = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

function assertUuid(v: unknown, what: string): asserts v is ID {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ServiceError(`${what}: некорректный идентификатор`)
}

function uuidList(v: unknown, what: string): ID[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > 500) throw new ServiceError(`${what}: некорректный список`)
  for (const id of v) assertUuid(id, what)
  return [...new Set(v as ID[])]
}

const clamp = (v: unknown, min: number, max: number, field: string) => {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n) || n < min || n > max) throw new ServiceError(`Значение от ${min} до ${max}`, field)
  return n
}

async function loadSources(id?: ID): Promise<RepostSource[]> {
  const sources = await q<Record<string, unknown>>(
    `select s.*,
       (select count(*)::int from repost_posts p where p.source_id = s.id and p.status = 'done' and p.done_at > now() - interval '24 hours') as today,
       (select count(*)::int from repost_posts p where p.source_id = s.id and p.status in ('scheduled', 'sending')) as scheduled,
       (select count(*)::int from repost_posts p where p.source_id = s.id and p.status = 'failed') as failed
     from repost_sources s ${id ? 'where s.id = $1' : ''} order by s.created_at`,
    id ? [id] : [],
  )
  if (!sources.length) return []
  const members = await q<Record<string, unknown>>(
    `select ra.*, a.display_name, a.username,
            (a.status = 'active' and a.session_encrypted is not null) as active,
            count(p.*) filter (where p.status = 'done')::int as done,
            count(p.*) filter (where p.status = 'failed')::int as failed,
            count(p.*) filter (where p.status in ('scheduled', 'sending'))::int as scheduled,
            max(p.done_at) as last_repost_at
       from repost_accounts ra
       join telegram_accounts a on a.id = ra.account_id
       left join repost_posts p on p.source_id = ra.source_id and p.account_id = ra.account_id
      where ra.source_id = any($1::uuid[])
      group by ra.source_id, ra.account_id, a.id
      order by a.display_name`,
    [sources.map((s) => s.id)],
  )
  return sources.map((s) => ({
    id: String(s.id),
    username: String(s.username),
    title: String(s.title ?? ''),
    enabled: !!s.enabled,
    dropAuthor: !!s.drop_author,
    spreadMinutes: Number(s.spread_minutes),
    channelTitle: String(s.channel_title),
    backfill: Number(s.backfill),
    checkedAt: ISO(s.checked_at),
    lastError: (s.last_error as string | null) ?? null,
    lastPostId: s.last_post_id === null ? null : Number(s.last_post_id),
    stats: { today: Number(s.today ?? 0), scheduled: Number(s.scheduled ?? 0), failed: Number(s.failed ?? 0) },
    members: members
      .filter((m) => m.source_id === s.id)
      .map(
        (m): RepostMember => ({
          accountId: String(m.account_id),
          name: String(m.display_name),
          username: (m.username as string | null) ?? null,
          active: !!m.active,
          channelUsername: (m.channel_username as string | null) ?? null,
          channelTitle: (m.channel_title as string | null) ?? null,
          hasChannel: !!m.channel_id,
          createRequested: !!m.create_requested,
          error: (m.error as string | null) ?? null,
          done: Number(m.done ?? 0),
          failed: Number(m.failed ?? 0),
          scheduled: Number(m.scheduled ?? 0),
          lastRepostAt: ISO(m.last_repost_at),
        }),
      ),
  }))
}

export const repostService: RepostApi = {
  async listRepostSources() {
    return loadSources()
  },

  async saveRepostSource(id, input) {
    if (id !== null) assertUuid(id, 'Источник')
    let username: string
    try {
      const target = parseChatLink(String(input?.link ?? ''))
      if (target.kind !== 'username') throw new Error('Нужен публичный канал: @username или https://t.me/username')
      username = target.value
    } catch (err) {
      throw new ServiceError(err instanceof Error ? err.message : 'Некорректная ссылка', 'link')
    }
    const channelTitle = String(input?.channelTitle ?? '').trim().slice(0, 128) || DEFAULT_REPOST_CHANNEL_TITLE
    const values = [
      username,
      !!input?.enabled,
      !!input?.dropAuthor,
      clamp(input?.spreadMinutes, 0, 720, 'spreadMinutes'),
      channelTitle,
      clamp(input?.backfill, 0, 20, 'backfill'),
    ]
    const clash = await q1<{ id: string }>('select id from repost_sources where lower(username) = lower($1) and ($2::uuid is null or id <> $2)', [username, id])
    if (clash) throw new ServiceError(`@${username} уже добавлен`, 'link')
    let row: { id: string } | null
    if (id === null) {
      row = await q1<{ id: string }>(
        `insert into repost_sources (username, enabled, drop_author, spread_minutes, channel_title, backfill) values ($1, $2, $3, $4, $5, $6) returning id`,
        values,
      )
    } else {
      // A different source channel starts from scratch: its post ids have nothing to do with the old one.
      row = await q1<{ id: string }>(
        `update repost_sources set
           last_post_id = case when lower(username) = lower($1) then last_post_id end,
           checked_at = case when lower(username) = lower($1) then checked_at end,
           username = $1, enabled = $2, drop_author = $3, spread_minutes = $4, channel_title = $5, backfill = $6, updated_at = now()
         where id = $7 returning id`,
        [...values, id],
      )
      if (!row) throw new ServiceError('Источник не найден')
    }
    return (await loadSources(row!.id))[0]
  },

  async deleteRepostSource(id) {
    assertUuid(id, 'Источник')
    await q('delete from repost_sources where id = $1', [id])
  },

  async setRepostAccounts(sourceId, input) {
    assertUuid(sourceId, 'Источник')
    const add = uuidList(input?.add, 'Аккаунты')
    const remove = uuidList(input?.remove, 'Аккаунты')
    if (!(await q1('select 1 from repost_sources where id = $1', [sourceId]))) throw new ServiceError('Источник не найден')
    const added = add.length
      ? await q(
          `insert into repost_accounts (source_id, account_id)
           select $1, a.id from telegram_accounts a where a.id = any($2::uuid[]) on conflict do nothing returning account_id`,
          [sourceId, add],
        )
      : []
    if (remove.length) {
      await q(`update repost_posts set status = 'cancelled', error = 'Аккаунт убран из автопостинга' where source_id = $1 and account_id = any($2::uuid[]) and status = 'scheduled'`, [
        sourceId,
        remove,
      ])
    }
    const removed = remove.length ? await q('delete from repost_accounts where source_id = $1 and account_id = any($2::uuid[]) returning account_id', [sourceId, remove]) : []
    return { added: added.length, removed: removed.length }
  },

  async requestRepostChannels(sourceId, accountIds) {
    assertUuid(sourceId, 'Источник')
    const ids = uuidList(accountIds, 'Аккаунты')
    const rows = await q(
      `update repost_accounts set create_requested = true, checked_at = null, error = null
        where source_id = $1 and account_id = any($2::uuid[]) and channel_id is null returning account_id`,
      [sourceId, ids],
    )
    return { requested: rows.length }
  },

  async retryRepostFailed(sourceId) {
    assertUuid(sourceId, 'Источник')
    const rows = await q(
      `update repost_posts set status = 'scheduled', attempts = 0, error = null, done_at = null, scheduled_at = now() + (random() * interval '10 minutes')
        where source_id = $1 and status = 'failed' returning id`,
      [sourceId],
    )
    return { requeued: rows.length }
  },

  async listRepostPosts(query) {
    const where: string[] = []
    const params: unknown[] = []
    if (query?.sourceId) {
      assertUuid(query.sourceId, 'Источник')
      params.push(query.sourceId)
      where.push(`p.source_id = $${params.length}`)
    }
    if (query?.status) {
      if (!STATUSES.includes(query.status)) throw new ServiceError('Некорректный статус')
      params.push(query.status)
      where.push(`p.status = $${params.length}`)
    }
    const limit = Math.min(200, Math.max(1, Math.round(Number(query?.limit ?? 50)) || 50))
    const rows = await q<Record<string, unknown>>(
      `select p.id, s.username as source_username, a.display_name, ra.channel_username, p.post_ids::text[] as post_ids, p.preview, p.status,
              p.scheduled_at, p.done_at, p.error
         from repost_posts p
         join repost_sources s on s.id = p.source_id
         join telegram_accounts a on a.id = p.account_id
         left join repost_accounts ra on ra.source_id = p.source_id and ra.account_id = p.account_id
        ${where.length ? `where ${where.join(' and ')}` : ''}
        order by coalesce(p.done_at, p.scheduled_at) desc limit ${limit}`,
      params,
    )
    return rows.map(
      (r): RepostPost => ({
        id: String(r.id),
        sourceUsername: String(r.source_username),
        accountName: String(r.display_name),
        channelUsername: (r.channel_username as string | null) ?? null,
        postIds: (r.post_ids as string[]).map(Number),
        preview: (r.preview as string | null) ?? null,
        status: r.status as RepostStatus,
        scheduledAt: ISO(r.scheduled_at)!,
        doneAt: ISO(r.done_at),
        error: (r.error as string | null) ?? null,
      }),
    )
  },
}
