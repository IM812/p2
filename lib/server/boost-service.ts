import 'server-only'
import { type BoostAction, type BoostApi, type BoostCampaign, type BoostCampaignInput, type BoostMutual, type BoostTask, normalizeBoostSettings } from '../api/boost'
import { ServiceError } from '../api/service'
import { parseChatLink } from '../chat-link'
import type { ID } from '../types'
import { q, q1 } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODEL_RE = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i
const ACTIONS: BoostAction[] = ['subscribe', 'view', 'react', 'comment']
const STATUSES = ['scheduled', 'done', 'failed', 'skipped', 'cancelled']
const ISO = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

/** Who may act at all: authorized and not stopped by Telegram. */
export const BOOST_ELIGIBLE_SQL = `a.status = 'active' and a.session_encrypted is not null`

function assertUuid(v: unknown, what: string): asserts v is ID {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ServiceError(`${what}: некорректный идентификатор`)
}

const CAMPAIGN_SQL = `
  select c.*,
    (select count(*)::int from boost_members m where m.campaign_id = c.id) as n_members,
    (select max(t.done_at) from boost_tasks t where t.campaign_id = c.id and t.status = 'done') as last_action_at,
    (select o.display_name from telegram_accounts o where o.id = c.owner_account_id) as owner_name,
    coalesce((select jsonb_object_agg(x.action, jsonb_build_object('today', x.today, 'scheduled', x.scheduled, 'failed', x.failed))
      from (select t.action,
                   count(*) filter (where t.status = 'done' and t.done_at > now() - interval '24 hours')::int as today,
                   count(*) filter (where t.status = 'scheduled')::int as scheduled,
                   count(*) filter (where t.status = 'failed' and t.created_at > now() - interval '7 days')::int as failed
              from boost_tasks t where t.campaign_id = c.id group by t.action) x), '{}'::jsonb) as stats
  from boost_campaigns c`

function mapCampaign(r: Record<string, unknown>): BoostCampaign {
  const stats = (r.stats ?? {}) as Record<string, { today: number; scheduled: number; failed: number }>
  const of = (a: BoostAction) => stats[a] ?? { today: 0, scheduled: 0, failed: 0 }
  return {
    id: String(r.id),
    name: String(r.name),
    channelLink: String(r.channel_link),
    channelTitle: String(r.channel_title ?? ''),
    enabled: !!r.enabled,
    settings: normalizeBoostSettings(r.settings),
    createdAt: ISO(r.created_at)!,
    members: Number(r.n_members ?? 0),
    subscribeQueued: of('subscribe').scheduled,
    subscribeFailed: of('subscribe').failed,
    stats: { view: of('view'), react: of('react'), comment: of('comment') },
    lastActionAt: ISO(r.last_action_at),
    ownerName: (r.owner_name as string | null) ?? (r.owner_account_id ? 'аккаунт' : null),
    auto: !!r.auto,
  }
}

async function mutualState(): Promise<BoostMutual> {
  const row = await q1<{ enabled: boolean; subscribers: number; spread_hours: number; channels: number; scanned: number; total: number }>(
    `select m.enabled, m.subscribers, m.spread_hours,
       (select count(*)::int from boost_campaigns where owner_account_id is not null) as channels,
       (select count(*)::int from telegram_accounts a join boost_owned_scans s on s.account_id = a.id where ${BOOST_ELIGIBLE_SQL} and s.error is null) as scanned,
       (select count(*)::int from telegram_accounts a where ${BOOST_ELIGIBLE_SQL}) as total
     from boost_mutual m where m.id = 1`,
  )
  if (!row) throw new ServiceError('Взаимная раскачка не настроена — примените миграции базы')
  return { enabled: row.enabled, subscribers: row.subscribers, spreadHours: row.spread_hours, channels: row.channels, scanned: row.scanned, total: row.total }
}

function mapTask(r: Record<string, unknown>): BoostTask {
  return {
    id: String(r.id),
    campaignId: String(r.campaign_id),
    campaignName: String(r.campaign_name ?? ''),
    accountId: String(r.account_id),
    accountName: String(r.account_name ?? ''),
    action: r.action as BoostAction,
    status: r.status as BoostTask['status'],
    scheduledAt: ISO(r.scheduled_at)!,
    doneAt: ISO(r.done_at),
    postId: r.post_id == null ? null : Number(r.post_id),
    detail: (r.detail as string | null) ?? null,
    error: (r.error as string | null) ?? null,
  }
}

function validInput(input: BoostCampaignInput) {
  const name = String(input?.name ?? '').trim().slice(0, 120)
  const link = String(input?.channelLink ?? '').trim()
  if (!link) throw new ServiceError('Укажите ссылку на канал', 'channelLink')
  try {
    parseChatLink(link)
  } catch (err) {
    throw new ServiceError(err instanceof Error ? err.message : 'Некорректная ссылка', 'channelLink')
  }
  const settings = normalizeBoostSettings(input?.settings)
  if (settings.comment.model && !MODEL_RE.test(settings.comment.model)) throw new ServiceError('Модель в формате provider/model', 'model')
  return { name: name || link.replace(/^https?:\/\/t\.me\//i, '@'), link, settings, enabled: input?.enabled !== false }
}

async function campaignById(id: ID) {
  const row = await q1<Record<string, unknown>>(`${CAMPAIGN_SQL} where c.id = $1`, [id])
  if (!row) throw new ServiceError('Канал не найден')
  return mapCampaign(row)
}

export const boostService: BoostApi = {
  async listBoostCampaigns() {
    return (await q<Record<string, unknown>>(`${CAMPAIGN_SQL} order by c.created_at desc`)).map(mapCampaign)
  },

  async getBoostPool() {
    const row = await q1<{ total: number; universal: number }>(
      `select count(*)::int as total, count(*) filter (where a.role = 'universal')::int as universal from telegram_accounts a where ${BOOST_ELIGIBLE_SQL}`,
    )
    const total = row?.total ?? 0
    const universal = row?.universal ?? 0
    return { total, universal, engaged: total - universal }
  },

  async saveBoostCampaign(id, input) {
    const v = validInput(input)
    if (id) {
      assertUuid(id, 'Канал')
      const prev = await q1<{ channel_link: string }>('select channel_link from boost_campaigns where id = $1', [id])
      if (!prev) throw new ServiceError('Канал не найден')
      if (prev.channel_link !== v.link) {
        const members = await q1<{ n: number }>('select count(*)::int as n from boost_members where campaign_id = $1', [id])
        if ((members?.n ?? 0) > 0) throw new ServiceError('Аккаунты уже подписаны на этот канал — создайте для другого канала новую раскачку', 'channelLink')
      }
      await q(
        `update boost_campaigns set name = $2, channel_link = $3, enabled = $4, settings = $5::jsonb, updated_at = now(),
           channel_id = case when channel_link = $3 then channel_id else null end,
           -- Новые настройки вступают в силу со следующего планирования, а не завтра.
           planned_day = null
         where id = $1`,
        [id, v.name, v.link, v.enabled, JSON.stringify(v.settings)],
      )
      // Уже запланированное на сегодня по выключенным действиям не выполняем.
      const off = (['view', 'react', 'comment'] as const).filter((a) => !v.settings[a].enabled)
      if (off.length) {
        await q(`update boost_tasks set status = 'cancelled', error = 'Действие выключено в настройках' where campaign_id = $1 and status = 'scheduled' and action = any($2::text[])`, [id, off])
      }
      return campaignById(id)
    }
    const dup = await q1('select id from boost_campaigns where lower(channel_link) = lower($1)', [v.link])
    if (dup) throw new ServiceError('Этот канал уже раскачивается', 'channelLink')
    const row = await q1<{ id: ID }>(
      `insert into boost_campaigns (name, channel_link, enabled, settings) values ($1, $2, $3, $4::jsonb) returning id`,
      [v.name, v.link, v.enabled, JSON.stringify(v.settings)],
    )
    return campaignById(row!.id)
  },

  async deleteBoostCampaign(id) {
    assertUuid(id, 'Канал')
    await q('delete from boost_campaigns where id = $1', [id])
  },

  async startBoostSubscribe(id, input) {
    assertUuid(id, 'Канал')
    const spreadHours = Number(input?.spreadHours)
    if (!Number.isFinite(spreadHours) || spreadHours < 1 || spreadHours > 24 * 14) throw new ServiceError('Разброс: от 1 часа до 14 дней', 'spreadHours')
    const limit = Math.max(0, Math.min(5000, Math.floor(Number(input?.limit) || 0)))
    const campaign = await q1<{ id: ID }>('select id from boost_campaigns where id = $1', [id])
    if (!campaign) throw new ServiceError('Канал не найден')
    const already = await q1<{ n: number }>('select count(*)::int as n from boost_members where campaign_id = $1', [id])
    // Each account gets its own random moment in the window, so subscriptions trickle in instead of arriving in a burst.
    const rows = await q<{ id: ID }>(
      `insert into boost_tasks (campaign_id, account_id, action, scheduled_at)
       select $1, a.id, 'subscribe', now() + interval '2 minutes' + random() * make_interval(secs => $2)
         from telegram_accounts a
        where ${BOOST_ELIGIBLE_SQL}
          and a.id is distinct from (select owner_account_id from boost_campaigns where id = $1)
          and not exists (select 1 from boost_members m where m.campaign_id = $1 and m.account_id = a.id)
          and not exists (select 1 from boost_tasks t where t.campaign_id = $1 and t.account_id = a.id and t.action = 'subscribe' and t.status in ('scheduled', 'done'))
        order by random()
        ${limit ? `limit ${limit}` : ''}
       on conflict do nothing
       returning id`,
      [id, Math.round(spreadHours * 3600)],
    )
    if (!rows.length && !(await q1(`select 1 from telegram_accounts a where ${BOOST_ELIGIBLE_SQL} limit 1`))) throw new ServiceError('Нет авторизованных активных аккаунтов — сначала подключите аккаунты')
    return { planned: rows.length, alreadyMembers: already?.n ?? 0 }
  },

  async clearBoostQueue(id) {
    assertUuid(id, 'Канал')
    const rows = await q(`update boost_tasks set status = 'cancelled', error = 'Очередь очищена оператором', locked_at = null where campaign_id = $1 and status = 'scheduled' returning id`, [id])
    return { cancelled: rows.length }
  },

  async listBoostTasks(query) {
    const page = Math.max(1, Math.floor(Number(query?.page) || 1))
    const pageSize = Math.min(100, Math.max(10, Math.floor(Number(query?.pageSize) || 25)))
    const params: unknown[] = []
    const where: string[] = []
    if (query?.campaignId) {
      assertUuid(query.campaignId, 'Канал')
      params.push(query.campaignId)
      where.push(`t.campaign_id = $${params.length}`)
    }
    if (query?.action) {
      if (!ACTIONS.includes(query.action)) throw new ServiceError('Неизвестное действие')
      params.push(query.action)
      where.push(`t.action = $${params.length}`)
    }
    if (query?.status) {
      if (!STATUSES.includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where.push(`t.status = $${params.length}`)
    }
    const sql = where.length ? `where ${where.join(' and ')}` : ''
    // Upcoming work first (soonest at the top), then history (newest first).
    const [rows, total] = await Promise.all([
      q<Record<string, unknown>>(
        `select t.*, c.name as campaign_name, a.display_name as account_name
           from boost_tasks t join boost_campaigns c on c.id = t.campaign_id join telegram_accounts a on a.id = t.account_id
           ${sql}
          order by (t.status = 'scheduled') desc,
                   case when t.status = 'scheduled' then t.scheduled_at end asc,
                   coalesce(t.done_at, t.scheduled_at) desc
          limit ${pageSize} offset ${(page - 1) * pageSize}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from boost_tasks t ${sql}`, params),
    ])
    return { items: rows.map(mapTask), total: total?.n ?? 0, page, pageSize }
  },

  async getBoostMutual() {
    return mutualState()
  },

  async saveBoostMutual(input) {
    const subscribers = Math.floor(Number(input?.subscribers))
    if (!Number.isFinite(subscribers) || subscribers < 1 || subscribers > 500) throw new ServiceError('Подписчиков на канал: от 1 до 500', 'subscribers')
    const spreadHours = Math.floor(Number(input?.spreadHours))
    if (!Number.isFinite(spreadHours) || spreadHours < 1 || spreadHours > 24 * 14) throw new ServiceError('Разброс: от 1 часа до 14 дней', 'spreadHours')
    const enabled = !!input?.enabled
    // last_topup_at = null: a raised target is applied on the next worker cycle, not ten minutes later.
    await q('update boost_mutual set enabled = $1, subscribers = $2, spread_hours = $3, last_topup_at = null, updated_at = now() where id = 1', [enabled, subscribers, spreadHours])
    await q('update boost_campaigns set enabled = $1, updated_at = now() where auto and enabled <> $1', [enabled])
    return mutualState()
  },
}
