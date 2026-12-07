import 'server-only'
import { type DataService, ServiceError } from '../api/service'
import {
  EMPTY_PROFILE,
  NEUROCOMMENT_STATUSES,
  type NeurocommentCampaignRef,
  type NeurocommentCampaignSummary,
  type NeurocommentDetail,
  type NeurocommentEvent,
  type NeurocommentItem,
  type NeurocommentProfile,
  type NeurocommentSettings,
  type NeurocommentStats,
  type NeurocommentStatus,
  type NeurocommentVariant,
  type NeurocommentView,
  type RejectReason,
  STYLE_PRESETS,
} from '../neurocomment'
import { aiProblem, loadAiConfig } from '../runtime/ai-runner'
import { localDayStart } from '../runtime/ai-usage'
import { errorText } from '../runtime/events'
import { analyzePost, checkQuality, generateVariants, normalizeProfile } from '../runtime/neurocomment-ai'
import { generateItem, loadNcSettings, loadNcSettingsForComment, ncCampaignLog, ncLog, recheckVariant } from '../runtime/neurocomment-pipeline'
import { parseChatLink } from '../runtime/tg-chats'
import type { AppSettings, ID } from '../types'
import { q, q1, tx } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_LINKS = 200
const ISO = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)
const NUM = (v: unknown) => (v === null || v === undefined ? null : Number(v))

function assertId(id: unknown, what: string): asserts id is ID {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError(`${what} не найден`)
}

function intIn(v: unknown, field: string, label: string, min: number, max: number) {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ServiceError(`${label}: целое число от ${min} до ${max}`, field)
  return v
}

async function timezone() {
  return (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data.timezone ?? 'UTC'
}

/** Channel links are stored in one canonical form so the same channel can't be added twice. */
function canonicalLink(raw: string) {
  const target = parseChatLink(raw)
  return target.kind === 'invite' ? `https://t.me/+${target.value}` : `https://t.me/${target.value.replace(/^@/, '')}`
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback
}

function text(v: unknown, max: number, label: string, field: string) {
  const s = typeof v === 'string' ? v.trim() : ''
  if (s.length > max) throw new ServiceError(`${label}: не длиннее ${max} символов`, field)
  return s
}

function validateProfile(raw: unknown): NeurocommentProfile {
  const p = normalizeProfile(raw)
  const customStyles = p.customStyles.slice(0, 20).map((s, i) => {
    const name = text(s?.name, 60, 'Название стиля', 'customStyles')
    const instructions = text(s?.instructions, 1500, 'Описание стиля', 'customStyles')
    if (!name) throw new ServiceError(`Стиль № ${i + 1}: укажите название`, 'customStyles')
    if (instructions.length < 10) throw new ServiceError(`Стиль «${name}»: опишите, как писать (от 10 символов)`, 'customStyles')
    const id = typeof s?.id === 'string' && /^custom-[a-z0-9-]{1,40}$/.test(s.id) ? s.id : `custom-${crypto.randomUUID().slice(0, 8)}`
    return { id, name, instructions }
  })
  const styleIds = [...STYLE_PRESETS, ...customStyles].map((s) => s.id)
  const b = p.behavior
  return {
    project: {
      description: text(p.project.description, 2000, 'Описание проекта', 'project.description'),
      niche: text(p.project.niche, 300, 'Ниша', 'project.niche'),
      directions: text(p.project.directions, 1000, 'Направления', 'project.directions'),
      audience: text(p.project.audience, 1000, 'Целевая аудитория', 'project.audience'),
      advantages: text(p.project.advantages, 1000, 'Преимущества', 'project.advantages'),
      extra: text(p.project.extra, 2000, 'Дополнительная информация', 'project.extra'),
    },
    behavior: {
      styleId: styleIds.includes(b.styleId) ? b.styleId : EMPTY_PROFILE.behavior.styleId,
      tone: text(b.tone, 200, 'Тональность', 'behavior.tone'),
      length: oneOf(b.length, ['short', 'medium', 'long'] as const, 'short'),
      expertise: oneOf(b.expertise, ['basic', 'confident', 'expert'] as const, 'confident'),
      formality: oneOf(b.formality, ['informal', 'neutral', 'formal'] as const, 'neutral'),
      questions: oneOf(b.questions, ['never', 'sometimes', 'often'] as const, 'sometimes'),
      brandMentions: oneOf(b.brandMentions, ['never', 'when_relevant'] as const, 'never'),
      links: Boolean(b.links),
    },
    customStyles,
    restrictions: text(p.restrictions, 2000, 'Запреты', 'restrictions'),
  }
}

function toSettings(s: Record<string, unknown>): NeurocommentSettings {
  return {
    enabled: Boolean(s.enabled),
    mode: s.mode === 'auto' ? 'auto' : 'moderation',
    profile: normalizeProfile(s.profile),
    prompt: String(s.prompt ?? ''),
    model: String(s.model ?? ''),
    minRelevance: Number(s.min_relevance),
    minQuality: Number(s.min_quality),
    variantsCount: Number(s.variants_count),
    maxRegenerations: Number(s.max_regenerations),
    analyzeDiscussion: Boolean(s.analyze_discussion),
    minDelaySeconds: Number(s.min_delay_seconds),
    maxDelaySeconds: Number(s.max_delay_seconds),
    dailyLimitPerAccount: Number(s.daily_limit_per_account),
    dailyLimitPerChannel: Number(s.daily_limit_per_channel ?? 3),
    autoPause: s.auto_pause !== false,
    pauseAfterDeletions: Number(s.pause_after_deletions ?? 1),
    minPostLength: Number(s.min_post_length),
  }
}

/** Comments of one project: they belong to it through their channel. */
const IN_CAMPAIGN = (param: string) => `channel_id in (select id from neurocomment_channels where campaign_id = ${param})`

async function campaignRef(id: ID): Promise<NeurocommentCampaignRef & { row: Record<string, unknown> }> {
  const row = await q1<Record<string, unknown>>(
    `select p.*, cat.name as category_name from neurocomment_campaigns p left join categories cat on cat.id = p.category_id where p.id = $1`,
    [id],
  )
  if (!row) throw new ServiceError('Проект нейрокомментинга не найден')
  return { id: String(row.id), name: String(row.name), categoryId: (row.category_id as ID | null) ?? null, categoryName: (row.category_name as string | null) ?? null, row }
}

async function loadCampaigns(id?: ID): Promise<NeurocommentCampaignSummary[]> {
  const since = await localDayStart(await timezone())
  const rows = await q<Record<string, unknown>>(
    `select p.id, p.name, p.category_id, cat.name as category_name, p.enabled, p.mode, p.created_at,
       (select count(*)::int from neurocomment_accounts a where a.campaign_id = p.id) as accounts,
       (select count(*)::int from neurocomment_channels ch where ch.campaign_id = p.id) as channels,
       (select count(*)::int from neurocomment_channels ch where ch.campaign_id = p.id and ch.paused_at is not null) as paused_channels,
       (select count(*)::int from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
          where ch.campaign_id = p.id and c.status = 'sent' and c.sent_at >= $1) as sent_today,
       (select count(*)::int from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
          where ch.campaign_id = p.id and c.status = 'sent') as sent_total,
       (select count(*)::int from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
          where ch.campaign_id = p.id and c.status = 'awaiting_approval') as awaiting,
       (select max(e.created_at) from neurocomment_events e where e.campaign_id = p.id) as last_activity_at
     from neurocomment_campaigns p left join categories cat on cat.id = p.category_id
     where $2::uuid is null or p.id = $2::uuid
     order by p.created_at`,
    [since, id ?? null],
  )
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    categoryId: (r.category_id as ID | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    enabled: Boolean(r.enabled),
    mode: r.mode === 'auto' ? 'auto' : 'moderation',
    accounts: Number(r.accounts),
    channels: Number(r.channels),
    pausedChannels: Number(r.paused_channels),
    sentToday: Number(r.sent_today),
    sentTotal: Number(r.sent_total),
    awaitingApproval: Number(r.awaiting),
    lastActivityAt: ISO(r.last_activity_at),
    createdAt: ISO(r.created_at)!,
  }))
}

async function assertCategoryFree(categoryId: ID, campaignId: ID | null) {
  assertId(categoryId, 'Категория')
  const cat = await q1<{ name: string }>('select name from categories where id = $1', [categoryId])
  if (!cat) throw new ServiceError('Категория не найдена', 'categoryId')
  const taken = await q1<{ name: string }>('select name from neurocomment_campaigns where category_id = $1 and ($2::uuid is null or id <> $2::uuid)', [categoryId, campaignId])
  if (taken) throw new ServiceError(`К категории «${cat.name}» уже привязан проект «${taken.name}»`, 'categoryId')
  return cat
}

function campaignName(v: unknown) {
  const name = text(v, 120, 'Название проекта', 'name')
  if (!name) throw new ServiceError('Укажите название проекта', 'name')
  return name
}

async function loadView(campaignId: ID): Promise<NeurocommentView> {
  assertId(campaignId, 'Проект')
  const since = await localDayStart(await timezone())
  const [ref, accounts, perAccount, channels, stats, ai] = await Promise.all([
    campaignRef(campaignId),
    q<{ account_id: ID }>('select account_id from neurocomment_accounts where campaign_id = $1 order by created_at', [campaignId]),
    // Across every project: the per-account limit is about Telegram, which sees the account, not the project.
    q<{ account_id: ID; n: number }>(
      `select account_id, count(*)::int as n from neurocomment_comments where status = 'sent' and sent_at >= $1 and account_id is not null group by account_id`,
      [since],
    ),
    q<Record<string, unknown>>(
      `select ch.*, owner.display_name as owner_name, owner.username as owner_username,
         (select count(*)::int from neurocomment_memberships m where m.channel_id = ch.id) as joined_accounts,
         (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.status = 'sent') as sent_total,
         (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.status = 'sent' and c.sent_at >= $1) as sent_today,
         (select count(*)::int from neurocomment_memberships m where m.channel_id = ch.id and m.banned_at is not null) as banned_accounts,
         (select count(*)::int from neurocomment_comments c where c.channel_id = ch.id and c.deleted_at >= now() - interval '7 days') as deleted_recent
       from neurocomment_channels ch left join telegram_accounts owner on owner.id = ch.account_id
       where ch.campaign_id = $2 order by ch.created_at`,
      [since, campaignId],
    ),
    q1<{ sent: number; pending: number; awaiting: number; failed: number; rejected: number }>(
      `select count(*) filter (where status = 'sent' and sent_at >= $1)::int as sent,
              count(*) filter (where status in ('found', 'analyzing', 'relevant', 'awaiting_generation', 'generating', 'generated', 'approved', 'sending'))::int as pending,
              count(*) filter (where status = 'awaiting_approval')::int as awaiting,
              count(*) filter (where status = 'failed' and updated_at >= $1)::int as failed,
              count(*) filter (where status = 'rejected' and updated_at >= $1)::int as rejected
       from neurocomment_comments where ${IN_CAMPAIGN('$2')}`,
      [since, campaignId],
    ),
    loadAiConfig(),
  ])
  const { row: s, ...campaign } = ref
  return {
    campaign,
    settings: toSettings(s),
    accountIds: accounts.map((a) => a.account_id),
    sentTodayByAccount: Object.fromEntries(perAccount.map((r) => [r.account_id, r.n])),
    channels: channels.map((c) => ({
      id: String(c.id),
      link: String(c.link),
      title: String(c.title ?? ''),
      username: (c.username as string | null) ?? null,
      enabled: Boolean(c.enabled),
      lastError: (c.last_error as string | null) ?? null,
      checkedAt: ISO(c.checked_at),
      joinedAccounts: Number(c.joined_accounts),
      owner: c.account_id
        ? { id: String(c.account_id), name: String(c.owner_name ?? '—'), username: (c.owner_username as string | null) ?? null }
        : null,
      sentTotal: Number(c.sent_total),
      sentToday: Number(c.sent_today),
      pausedAt: ISO(c.paused_at),
      pauseReason: (c.pause_reason as string | null) ?? null,
      bannedAccounts: Number(c.banned_accounts),
      deletedRecent: Number(c.deleted_recent),
    })),
    stats: {
      sentToday: stats?.sent ?? 0,
      pending: stats?.pending ?? 0,
      awaitingApproval: stats?.awaiting ?? 0,
      failedToday: stats?.failed ?? 0,
      rejectedToday: stats?.rejected ?? 0,
    },
    aiProblem: aiProblem(ai),
  }
}

const ITEM_SELECT = `select c.*, coalesce(nullif(ch.title, ''), ch.link) as channel_title, ch.username as channel_username, ta.display_name as account_name
  from neurocomment_comments c
  join neurocomment_channels ch on ch.id = c.channel_id
  left join telegram_accounts ta on ta.id = c.account_id`

function toItem(r: Record<string, unknown>): NeurocommentItem {
  return {
    id: String(r.id),
    channelId: String(r.channel_id),
    channelTitle: String(r.channel_title),
    channelUsername: (r.channel_username as string | null) ?? null,
    postId: Number(r.post_id),
    postText: String(r.post_text),
    postAt: ISO(r.post_at),
    accountId: (r.account_id as string | null) ?? null,
    accountName: (r.account_name as string | null) ?? null,
    status: r.status as NeurocommentStatus,
    relevanceScore: NUM(r.relevance_score),
    qualityScore: NUM(r.quality_score),
    needsReview: Boolean(r.needs_review),
    rejectReason: (r.reject_reason as RejectReason | null) ?? null,
    commentText: (r.comment_text as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    regenerations: Number(r.regenerations ?? 0),
    scheduledAt: ISO(r.scheduled_at)!,
    sentAt: ISO(r.sent_at),
    createdAt: ISO(r.created_at)!,
  }
}

function toEvent(r: Record<string, unknown>): NeurocommentEvent {
  return {
    id: Number(r.id),
    commentId: (r.comment_id as string | null) ?? null,
    stage: r.stage as NeurocommentEvent['stage'],
    level: r.level as NeurocommentEvent['level'],
    message: String(r.message),
    createdAt: ISO(r.created_at)!,
    channelTitle: (r.channel_title as string | null) ?? null,
  }
}

async function loadDetail(id: ID): Promise<NeurocommentDetail> {
  const row = await q1<Record<string, unknown>>(`${ITEM_SELECT} where c.id = $1`, [id])
  if (!row) throw new ServiceError('Публикация не найдена')
  const [variants, events] = await Promise.all([
    q<Record<string, unknown>>('select * from neurocomment_variants where comment_id = $1 order by round desc, quality_score desc nulls last, created_at', [id]),
    q<Record<string, unknown>>('select * from neurocomment_events where comment_id = $1 order by created_at desc, id desc limit 100', [id]),
  ])
  return {
    ...toItem(row),
    analysis: (row.analysis as NeurocommentDetail['analysis']) ?? null,
    discussion: Array.isArray(row.discussion) ? (row.discussion as string[]) : [],
    selectedVariantId: (row.selected_variant_id as string | null) ?? null,
    approvedAt: ISO(row.approved_at),
    approvedBy: (row.approved_by as 'user' | 'rules' | null) ?? null,
    telegramMessageId: NUM(row.telegram_message_id),
    variants: variants.map(
      (v): NeurocommentVariant => ({
        id: String(v.id),
        round: Number(v.round),
        text: String(v.text),
        angle: String(v.angle ?? ''),
        edited: Boolean(v.edited),
        originalText: (v.original_text as string | null) ?? null,
        qualityScore: NUM(v.quality_score),
        quality: (v.quality as NeurocommentVariant['quality']) ?? null,
        passed: v.passed === null || v.passed === undefined ? null : Boolean(v.passed),
        createdAt: ISO(v.created_at)!,
      }),
    ),
    events: events.map(toEvent),
  }
}

/** Local calendar dates → [start, end) instants in the workspace timezone. */
async function dateRange(from: unknown, to: unknown) {
  if (typeof from !== 'string' || !DATE_RE.test(from) || typeof to !== 'string' || !DATE_RE.test(to)) throw new ServiceError('Укажите период: даты «с» и «по»')
  if (from > to) throw new ServiceError('Дата «с» позже даты «по»')
  const tz = await timezone()
  const r = await q1<{ start: Date; end: Date; days: number }>(
    `select ($1::date)::timestamp at time zone $3 as start, ($2::date + 1)::timestamp at time zone $3 as end, ($2::date - $1::date + 1) as days`,
    [from, to, tz],
  )
  if (!r || r.days > 366) throw new ServiceError('Период не больше года')
  return { start: r.start, end: r.end, days: Number(r.days), tz }
}

const ACTIVE_STATUSES: NeurocommentStatus[] = ['found', 'analyzing', 'relevant', 'awaiting_generation', 'generating', 'generated', 'awaiting_approval', 'approved', 'sending']
const DECIDABLE: NeurocommentStatus[] = ['awaiting_approval', 'generated', 'failed', 'rejected', 'approved']

async function setStatusGuarded(id: ID, allowed: NeurocommentStatus[], sql: string, params: unknown[]) {
  const row = await q1(`${sql} and status = any($${params.length + 1}::text[]) returning id`, [...params, allowed])
  if (!row) {
    const cur = await q1<{ status: string }>('select status from neurocomment_comments where id = $1', [id])
    if (!cur) throw new ServiceError('Публикация не найдена')
    throw new ServiceError('Статус публикации уже изменился — обновите страницу')
  }
}

export const neurocommentService: Pick<
  DataService,
  | 'listNeurocommentCampaigns'
  | 'createNeurocommentCampaign'
  | 'deleteNeurocommentCampaign'
  | 'getNeurocomment'
  | 'updateNeurocomment'
  | 'addNeurocommentChannels'
  | 'updateNeurocommentChannel'
  | 'deleteNeurocommentChannel'
  | 'listNeurocomments'
  | 'getNeurocommentItem'
  | 'regenerateNeurocomment'
  | 'editNeurocommentVariant'
  | 'selectNeurocommentVariant'
  | 'approveNeurocomment'
  | 'rejectNeurocomment'
  | 'requeueNeurocomment'
  | 'getNeurocommentStats'
  | 'previewNeurocomment'
> = {
  listNeurocommentCampaigns: () => loadCampaigns(),

  async createNeurocommentCampaign(input) {
    const name = campaignName(input?.name)
    const categoryId = input?.categoryId ?? null
    const category = categoryId ? await assertCategoryFree(categoryId, null) : null
    const copyFrom = input?.copyFrom ?? null
    if (copyFrom) await campaignRef(copyFrom)

    const id = await tx(async (client) => {
      let row: { id: ID } | undefined
      if (copyFrom) {
        row = (
          await client.query<{ id: ID }>(
            `insert into neurocomment_campaigns (name, category_id, mode, profile, prompt, model, min_relevance, min_quality, variants_count,
               max_regenerations, analyze_discussion, min_delay_seconds, max_delay_seconds, daily_limit_per_account, daily_limit_per_channel,
               auto_pause, pause_after_deletions, min_post_length)
             select $1, $2, mode, profile, prompt, model, min_relevance, min_quality, variants_count, max_regenerations, analyze_discussion,
               min_delay_seconds, max_delay_seconds, daily_limit_per_account, daily_limit_per_channel, auto_pause, pause_after_deletions, min_post_length
             from neurocomment_campaigns where id = $3 returning id`,
            [name, categoryId, copyFrom],
          )
        ).rows[0]
        if (row) {
          await client.query(
            'insert into neurocomment_accounts (campaign_id, account_id) select $1, account_id from neurocomment_accounts where campaign_id = $2',
            [row.id, copyFrom],
          )
        }
      } else {
        // A category's project starts from what the category already says about the product.
        const cat = categoryId ? await client.query<{ name: string; description: string }>('select name, description from categories where id = $1', [categoryId]) : null
        const profile = cat?.rows[0]
          ? { ...EMPTY_PROFILE, project: { ...EMPTY_PROFILE.project, niche: cat.rows[0].name, description: cat.rows[0].description ?? '' } }
          : EMPTY_PROFILE
        row = (
          await client.query<{ id: ID }>('insert into neurocomment_campaigns (name, category_id, profile) values ($1, $2, $3::jsonb) returning id', [
            name,
            categoryId,
            JSON.stringify(validateProfile(profile)),
          ])
        ).rows[0]
      }
      if (!row) throw new ServiceError('Не удалось создать проект')
      return row.id
    })
    await ncCampaignLog(id, 'system', 'info', category ? `Проект создан для категории «${category.name}»` : 'Проект создан')
    const [created] = await loadCampaigns(id)
    return created
  },

  async deleteNeurocommentCampaign(id) {
    assertId(id, 'Проект')
    const row = await q1('delete from neurocomment_campaigns where id = $1 returning id', [id])
    if (!row) throw new ServiceError('Проект нейрокомментинга не найден')
  },

  getNeurocomment: loadView,

  async updateNeurocomment(campaignId, patch) {
    assertId(campaignId, 'Проект')
    const cols: [string, unknown][] = []
    if (patch.name !== undefined) cols.push(['name', campaignName(patch.name)])
    if (patch.categoryId !== undefined) {
      if (patch.categoryId !== null) await assertCategoryFree(patch.categoryId, campaignId)
      cols.push(['category_id', patch.categoryId])
    }
    if (patch.enabled !== undefined) cols.push(['enabled', Boolean(patch.enabled)])
    if (patch.mode !== undefined) cols.push(['mode', oneOf(patch.mode, ['moderation', 'auto'] as const, 'moderation')])
    if (patch.profile !== undefined) cols.push(['profile', JSON.stringify(validateProfile(patch.profile))])
    if (patch.prompt !== undefined) cols.push(['prompt', text(patch.prompt, 4000, 'Дополнительные указания', 'prompt')])
    if (patch.model !== undefined) cols.push(['model', String(patch.model).trim().slice(0, 200)])
    if (patch.minRelevance !== undefined) cols.push(['min_relevance', intIn(patch.minRelevance, 'minRelevance', 'Порог релевантности', 0, 100)])
    if (patch.minQuality !== undefined) cols.push(['min_quality', intIn(patch.minQuality, 'minQuality', 'Порог качества', 0, 100)])
    if (patch.variantsCount !== undefined) cols.push(['variants_count', intIn(patch.variantsCount, 'variantsCount', 'Число вариантов', 1, 5)])
    if (patch.maxRegenerations !== undefined) cols.push(['max_regenerations', intIn(patch.maxRegenerations, 'maxRegenerations', 'Повторных генераций', 0, 5)])
    if (patch.analyzeDiscussion !== undefined) cols.push(['analyze_discussion', Boolean(patch.analyzeDiscussion)])
    if (patch.minDelaySeconds !== undefined) cols.push(['min_delay_seconds', intIn(patch.minDelaySeconds, 'minDelaySeconds', 'Задержка «от»', 0, 86_400)])
    if (patch.maxDelaySeconds !== undefined) cols.push(['max_delay_seconds', intIn(patch.maxDelaySeconds, 'maxDelaySeconds', 'Задержка «до»', 0, 86_400)])
    if (patch.dailyLimitPerAccount !== undefined) cols.push(['daily_limit_per_account', intIn(patch.dailyLimitPerAccount, 'dailyLimitPerAccount', 'Лимит в сутки', 1, 500)])
    if (patch.dailyLimitPerChannel !== undefined)
      cols.push(['daily_limit_per_channel', intIn(patch.dailyLimitPerChannel, 'dailyLimitPerChannel', 'Лимит на канал', 0, 100)])
    if (patch.autoPause !== undefined) cols.push(['auto_pause', Boolean(patch.autoPause)])
    if (patch.pauseAfterDeletions !== undefined)
      cols.push(['pause_after_deletions', intIn(patch.pauseAfterDeletions, 'pauseAfterDeletions', 'Удалений до паузы', 1, 20)])
    if (patch.minPostLength !== undefined) cols.push(['min_post_length', intIn(patch.minPostLength, 'minPostLength', 'Минимальная длина поста', 0, 4000)])

    let accountIds: ID[] | undefined
    if (patch.accountIds !== undefined) {
      if (!Array.isArray(patch.accountIds) || patch.accountIds.some((id) => typeof id !== 'string' || !UUID_RE.test(id)))
        throw new ServiceError('Аккаунты: некорректный список', 'accountIds')
      accountIds = [...new Set(patch.accountIds)]
      const found = await q<{ id: ID }>('select id from telegram_accounts where id = any($1::uuid[])', [accountIds])
      if (found.length !== accountIds.length) throw new ServiceError('Часть выбранных аккаунтов удалена — обновите страницу', 'accountIds')
    }

    const current = await q1<{ min_delay_seconds: number; max_delay_seconds: number }>('select min_delay_seconds, max_delay_seconds from neurocomment_campaigns where id = $1', [
      campaignId,
    ])
    if (!current) throw new ServiceError('Проект нейрокомментинга не найден')
    const pick = (col: string) => cols.find(([c]) => c === col)?.[1] as number | undefined
    const min = pick('min_delay_seconds') ?? current?.min_delay_seconds ?? 0
    const max = pick('max_delay_seconds') ?? current?.max_delay_seconds ?? 0
    if (min > max) throw new ServiceError('Задержка «от» больше, чем «до»', 'maxDelaySeconds')

    await tx(async (client) => {
      if (cols.length) {
        const sets = cols.map(([col], i) => `${col} = $${i + 2}${col === 'profile' ? '::jsonb' : ''}`).join(', ')
        await client.query(`update neurocomment_campaigns set ${sets}, updated_at = now() where id = $1`, [campaignId, ...cols.map(([, v]) => v)])
      }
      if (accountIds) {
        await client.query('delete from neurocomment_accounts where campaign_id = $1 and not (account_id = any($2::uuid[]))', [campaignId, accountIds])
        // A newly added account inherits the cooldown it already has in other projects.
        await client.query(
          `insert into neurocomment_accounts (campaign_id, account_id, last_used_at)
           select $1, a, (select max(last_used_at) from neurocomment_accounts x where x.account_id = a) from unnest($2::uuid[]) as a
           on conflict (campaign_id, account_id) do nothing`,
          [campaignId, accountIds],
        )
      }
    })
    if (patch.enabled !== undefined) await ncCampaignLog(campaignId, 'system', 'info', patch.enabled ? 'Нейрокомментинг включён' : 'Нейрокомментинг выключен')
    if (patch.mode !== undefined) await ncCampaignLog(campaignId, 'system', 'info', `Режим: ${patch.mode === 'auto' ? 'автоматический' : 'модерация'}`)
    return loadView(campaignId)
  },

  async addNeurocommentChannels(campaignId, links) {
    assertId(campaignId, 'Проект')
    await campaignRef(campaignId)
    if (!Array.isArray(links)) throw new ServiceError('Укажите ссылки на каналы', 'links')
    const lines = links.map((l) => String(l).trim()).filter(Boolean)
    if (!lines.length) throw new ServiceError('Укажите хотя бы одну ссылку на канал', 'links')
    if (lines.length > MAX_LINKS) throw new ServiceError(`За раз — не больше ${MAX_LINKS} ссылок`, 'links')
    const invalid: { link: string; error: string }[] = []
    const valid = new Set<string>()
    for (const line of lines) {
      try {
        valid.add(canonicalLink(line))
      } catch (err) {
        invalid.push({ link: line, error: errorText(err) })
      }
    }
    let added = 0
    if (valid.size) {
      const rows = await q(
        'insert into neurocomment_channels (campaign_id, link) select $1, unnest($2::text[]) on conflict (campaign_id, link) do nothing returning id',
        [campaignId, [...valid]],
      )
      added = rows.length
    }
    return { added, invalid }
  },

  async updateNeurocommentChannel(id, patch) {
    assertId(id, 'Канал')
    if (patch?.resume) {
      const row = await q1<{ title: string; link: string; campaign_id: ID }>(
        // resumed_at restarts the deletion counter, otherwise old deletions would pause it again right away.
        `update neurocomment_channels set paused_at = null, pause_reason = null, last_error = null, resumed_at = now() where id = $1 returning title, link, campaign_id`,
        [id],
      )
      if (!row) throw new ServiceError('Канал не найден')
      await q('update neurocomment_memberships set banned_at = null, ban_reason = null where channel_id = $1', [id])
      await ncCampaignLog(row.campaign_id, 'system', 'info', `Канал «${row.title || row.link}» снят с паузы оператором`)
      return
    }
    if (patch?.enabled === undefined) throw new ServiceError('Нечего изменить')
    const row = await q1('update neurocomment_channels set enabled = $2 where id = $1 returning id', [id, Boolean(patch.enabled)])
    if (!row) throw new ServiceError('Канал не найден')
  },

  async deleteNeurocommentChannel(id) {
    assertId(id, 'Канал')
    await q('delete from neurocomment_channels where id = $1', [id])
  },

  async listNeurocomments(query) {
    const params: unknown[] = []
    const where: string[] = []
    const add = (sql: string, v: unknown) => {
      params.push(v)
      where.push(sql.replace('?', `$${params.length}`))
    }
    assertId(query?.campaignId, 'Проект')
    add(`c.${IN_CAMPAIGN('?')}`, query.campaignId)
    if (query?.channelId) {
      assertId(query.channelId, 'Канал')
      add('c.channel_id = ?', query.channelId)
    }
    if (query?.from || query?.to) {
      const r = await dateRange(query.from ?? '2000-01-01', query.to ?? new Date().toISOString().slice(0, 10))
      add('c.created_at >= ?', r.start)
      add('c.created_at < ?', r.end)
    }
    if (query?.minRelevance !== undefined && query.minRelevance !== null) add('c.relevance_score >= ?', intIn(query.minRelevance, 'minRelevance', 'Релевантность', 0, 100))
    if (query?.search?.trim()) add(`(c.post_text ilike ? or c.comment_text ilike $${params.length + 1})`, `%${query.search.trim().replace(/[%_\\]/g, '\\$&')}%`)
    // Counts ignore the status filter so the tabs show what is behind each of them.
    const baseWhere = where.length ? `where ${where.join(' and ')}` : ''
    const countRows = await q<{ status: NeurocommentStatus; n: number }>(`select c.status, count(*)::int as n from neurocomment_comments c ${baseWhere} group by c.status`, params)

    if (query?.status) {
      if (query.status === 'active') add('c.status = any(?::text[])', ACTIVE_STATUSES)
      else if (NEUROCOMMENT_STATUSES.includes(query.status)) add('c.status = ?', query.status)
      else throw new ServiceError('Неизвестный статус')
    }
    const fullWhere = where.length ? `where ${where.join(' and ')}` : ''
    const pageSize = Math.min(100, Math.max(10, Number(query?.pageSize) || 25))
    const page = Math.max(1, Math.floor(Number(query?.page) || 1))
    const total = (await q1<{ n: number }>(`select count(*)::int as n from neurocomment_comments c ${fullWhere}`, params))?.n ?? 0
    const rows = await q<Record<string, unknown>>(
      `${ITEM_SELECT} ${fullWhere} order by c.created_at desc limit ${pageSize} offset ${(page - 1) * pageSize}`,
      params,
    )
    return { items: rows.map(toItem), total, counts: Object.fromEntries(countRows.map((r) => [r.status, r.n])) }
  },

  async getNeurocommentItem(id) {
    assertId(id, 'Публикация')
    return loadDetail(id)
  },

  async regenerateNeurocomment(id, input) {
    assertId(id, 'Публикация')
    const s = await loadNcSettingsForComment(id)
    if (!s) throw new ServiceError('Публикация не найдена')
    const problem = aiProblem(await loadAiConfig())
    if (problem) throw new ServiceError(problem)
    const instructions = text(input?.instructions, 1000, 'Указание', 'instructions')
    await setStatusGuarded(id, [...DECIDABLE, 'relevant', 'awaiting_generation'], `update neurocomment_comments set status = 'generating', locked_at = now(), updated_at = now() where id = $1`, [id])
    await ncLog(id, 'generation', 'info', instructions ? `Перегенерация по запросу оператора: «${instructions}»` : 'Перегенерация по запросу оператора')
    try {
      await generateItem(id, s, { by: 'user', instructions })
    } catch (err) {
      throw new ServiceError(`Не удалось сгенерировать: ${errorText(err)}`)
    }
    return loadDetail(id)
  },

  async editNeurocommentVariant(id, variantId, newText) {
    assertId(id, 'Публикация')
    assertId(variantId, 'Вариант')
    const body = text(newText, 2000, 'Комментарий', 'text')
    if (body.length < 2) throw new ServiceError('Комментарий пустой', 'text')
    const cur = await q1<{ status: NeurocommentStatus }>('select status from neurocomment_comments where id = $1', [id])
    if (!cur) throw new ServiceError('Публикация не найдена')
    if (!DECIDABLE.includes(cur.status)) throw new ServiceError('Сейчас публикацию нельзя редактировать — дождитесь окончания обработки')
    const v = await q1(
      `update neurocomment_variants set original_text = coalesce(original_text, text), text = $3, edited = true
       where id = $1 and comment_id = $2 returning id`,
      [variantId, id, body],
    )
    if (!v) throw new ServiceError('Вариант не найден')
    await q(
      `update neurocomment_comments set selected_variant_id = $2, comment_text = $3, status = case when status = 'approved' then 'awaiting_approval' else status end,
         approved_at = case when status = 'approved' then null else approved_at end, updated_at = now() where id = $1`,
      [id, variantId, body],
    )
    await ncLog(id, 'moderation', 'info', 'Оператор отредактировал комментарий')
    const s = await loadNcSettingsForComment(id)
    if (s && !aiProblem(await loadAiConfig())) {
      await recheckVariant(id, variantId, s).catch((err) => ncLog(id, 'quality', 'error', `Повторная проверка не выполнена: ${errorText(err)}`))
    }
    return loadDetail(id)
  },

  async selectNeurocommentVariant(id, variantId) {
    assertId(id, 'Публикация')
    assertId(variantId, 'Вариант')
    const v = await q1<{ text: string; quality_score: number | null; passed: boolean | null }>('select text, quality_score, passed from neurocomment_variants where id = $1 and comment_id = $2', [variantId, id])
    if (!v) throw new ServiceError('Вариант не найден')
    await setStatusGuarded(
      id,
      DECIDABLE,
      `update neurocomment_comments set selected_variant_id = $2, comment_text = $3, quality_score = $4, needs_review = $5, updated_at = now() where id = $1`,
      [id, variantId, v.text, v.quality_score, v.passed === false],
    )
    return loadDetail(id)
  },

  async approveNeurocomment(id, input) {
    assertId(id, 'Публикация')
    const cur = await q1<{ selected_variant_id: ID | null; comment_text: string | null }>('select selected_variant_id, comment_text from neurocomment_comments where id = $1', [id])
    if (!cur) throw new ServiceError('Публикация не найдена')
    let variantId = cur.selected_variant_id
    if (input?.variantId) {
      assertId(input.variantId, 'Вариант')
      variantId = input.variantId
    }
    const v = variantId ? await q1<{ text: string; quality_score: number | null }>('select text, quality_score from neurocomment_variants where id = $1 and comment_id = $2', [variantId, id]) : null
    const body = v?.text ?? cur.comment_text
    if (!body?.trim()) throw new ServiceError('Нет текста комментария: сгенерируйте или напишите вариант')
    await setStatusGuarded(
      id,
      ['awaiting_approval', 'generated', 'failed', 'rejected'],
      `update neurocomment_comments set status = 'approved', selected_variant_id = $2, comment_text = $3, quality_score = coalesce($4, quality_score),
         approved_at = now(), approved_by = 'user', reject_reason = null, error = null, attempts = 0, account_id = null,
         scheduled_at = greatest(scheduled_at, now()), updated_at = now() where id = $1`,
      [id, variantId, body, v?.quality_score ?? null],
    )
    await ncLog(id, 'moderation', 'info', 'Одобрено оператором, комментарий поставлен в очередь публикации')
    return loadDetail(id)
  },

  async rejectNeurocomment(id, input) {
    assertId(id, 'Публикация')
    const reason = text(input?.reason, 500, 'Причина', 'reason')
    await setStatusGuarded(
      id,
      [...ACTIVE_STATUSES.filter((s) => s !== 'sending' && s !== 'analyzing' && s !== 'generating'), 'failed'],
      `update neurocomment_comments set status = 'rejected', reject_reason = 'user', error = $2, locked_at = null, updated_at = now() where id = $1`,
      [id, reason || null],
    )
    await ncLog(id, 'moderation', 'info', reason ? `Отклонено оператором: ${reason}` : 'Отклонено оператором')
    return loadDetail(id)
  },

  async requeueNeurocomment(id, stage) {
    assertId(id, 'Публикация')
    if (stage !== 'analysis' && stage !== 'generation') throw new ServiceError('Неизвестный этап')
    await setStatusGuarded(
      id,
      ['rejected', 'failed', 'awaiting_approval'],
      `update neurocomment_comments set status = $2, reject_reason = null, error = null, attempts = 0, needs_review = false, locked_at = null, updated_at = now() where id = $1`,
      [id, stage === 'analysis' ? 'found' : 'awaiting_generation'],
    )
    await ncLog(id, 'moderation', 'info', stage === 'analysis' ? 'Отправлено на повторный анализ' : 'Отправлено на генерацию оператором')
    return loadDetail(id)
  },

  async getNeurocommentStats(query) {
    assertId(query?.campaignId, 'Проект')
    const campaignId = query.campaignId
    const { start, end, days, tz } = await dateRange(query?.from, query?.to)
    const unit = days <= 2 ? 'hour' : 'day'
    const p = [start, end, campaignId]
    const [totals, variants, series, bySource, reasons, events, last] = await Promise.all([
      q1<Record<string, number | null>>(
        `select
           count(*) filter (where created_at >= $1 and created_at < $2)::int as found,
           count(*) filter (where analyzed_at >= $1 and analyzed_at < $2)::int as analyzed,
           count(*) filter (where analyzed_at >= $1 and analyzed_at < $2 and coalesce(reject_reason, '') not in ('relevance', 'spam', 'unsuitable'))::int as relevant,
           count(*) filter (where generated_at >= $1 and generated_at < $2)::int as generated,
           count(*) filter (where approved_at >= $1 and approved_at < $2)::int as approved,
           count(*) filter (where sent_at >= $1 and sent_at < $2)::int as sent,
           count(*) filter (where status = 'rejected' and updated_at >= $1 and updated_at < $2)::int as rejected,
           count(*) filter (where status = 'failed' and updated_at >= $1 and updated_at < $2)::int as failed,
           coalesce(sum(regenerations) filter (where generated_at >= $1 and generated_at < $2), 0)::int as regenerations,
           count(*) filter (where status = 'awaiting_approval')::int as awaiting,
           round(avg(relevance_score) filter (where analyzed_at >= $1 and analyzed_at < $2))::int as avg_relevance
         from neurocomment_comments where ${IN_CAMPAIGN('$3')}`,
        p,
      ),
      q1<{ n: number; avg: number | null }>(
        `select count(*)::int as n, round(avg(v.quality_score))::int as avg from neurocomment_variants v
         join neurocomment_comments c on c.id = v.comment_id
         where v.created_at >= $1 and v.created_at < $2 and c.${IN_CAMPAIGN('$3')}`,
        p,
      ),
      q<{ key: string; found: number; relevant: number; generated: number; sent: number }>(
        `with b as (
           select generate_series(date_trunc($4, $1::timestamptz at time zone $3), date_trunc($4, ($2::timestamptz - interval '1 second') at time zone $3), ('1 ' || $4)::interval) as bucket
         ), cc as (select * from neurocomment_comments where ${IN_CAMPAIGN('$5')})
         select to_char(b.bucket, 'YYYY-MM-DD"T"HH24') as key,
           (select count(*) from cc c where date_trunc($4, c.created_at at time zone $3) = b.bucket)::int as found,
           (select count(*) from cc c where date_trunc($4, c.analyzed_at at time zone $3) = b.bucket
              and coalesce(c.reject_reason, '') not in ('relevance', 'spam', 'unsuitable'))::int as relevant,
           (select count(*) from cc c where date_trunc($4, c.generated_at at time zone $3) = b.bucket)::int as generated,
           (select count(*) from cc c where date_trunc($4, c.sent_at at time zone $3) = b.bucket)::int as sent
         from b order by b.bucket`,
        [start, end, tz, unit, campaignId],
      ),
      q<Record<string, unknown>>(
        `select ch.id, coalesce(nullif(ch.title, ''), ch.link) as title,
           count(c.id) filter (where c.created_at >= $1 and c.created_at < $2)::int as found,
           count(c.id) filter (where c.analyzed_at >= $1 and c.analyzed_at < $2 and coalesce(c.reject_reason, '') not in ('relevance', 'spam', 'unsuitable'))::int as relevant,
           count(c.id) filter (where c.sent_at >= $1 and c.sent_at < $2)::int as sent,
           count(c.id) filter (where c.status = 'failed' and c.updated_at >= $1 and c.updated_at < $2)::int as failed,
           round(avg(c.relevance_score) filter (where c.analyzed_at >= $1 and c.analyzed_at < $2))::int as avg_relevance
         from neurocomment_channels ch left join neurocomment_comments c on c.channel_id = ch.id
         where ch.campaign_id = $3
         group by ch.id order by sent desc, found desc, ch.created_at`,
        p,
      ),
      q<{ reason: RejectReason; n: number }>(
        `select reject_reason as reason, count(*)::int as n from neurocomment_comments
         where status = 'rejected' and reject_reason is not null and updated_at >= $1 and updated_at < $2 and ${IN_CAMPAIGN('$3')}
         group by 1 order by 2 desc`,
        p,
      ),
      q<Record<string, unknown>>(
        `select e.*, coalesce(nullif(ch.title, ''), ch.link) as channel_title from neurocomment_events e
         left join neurocomment_comments c on c.id = e.comment_id left join neurocomment_channels ch on ch.id = c.channel_id
         where e.created_at >= $1 and e.created_at < $2 and e.campaign_id = $3 order by e.created_at desc, e.id desc limit 40`,
        p,
      ),
      q1<{ at: Date | null }>('select max(created_at) as at from neurocomment_events where campaign_id = $1', [campaignId]),
    ])
    const fmt = new Intl.DateTimeFormat('ru-RU', unit === 'hour' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' })
    const t = totals ?? {}
    const result: NeurocommentStats = {
      totals: {
        found: Number(t.found ?? 0),
        analyzed: Number(t.analyzed ?? 0),
        relevant: Number(t.relevant ?? 0),
        generated: Number(t.generated ?? 0),
        variants: variants?.n ?? 0,
        approved: Number(t.approved ?? 0),
        sent: Number(t.sent ?? 0),
        rejected: Number(t.rejected ?? 0),
        failed: Number(t.failed ?? 0),
        regenerations: Number(t.regenerations ?? 0),
        awaitingApproval: Number(t.awaiting ?? 0),
        avgRelevance: NUM(t.avg_relevance),
        avgQuality: NUM(variants?.avg),
      },
      series: series.map((r) => {
        const [d, h] = r.key.split('T')
        const date = new Date(`${d}T${h}:00:00`)
        return { key: r.key, label: fmt.format(date), found: r.found, relevant: r.relevant, generated: r.generated, sent: r.sent }
      }),
      bySource: bySource.map((r) => ({
        channelId: String(r.id),
        title: String(r.title),
        found: Number(r.found),
        relevant: Number(r.relevant),
        sent: Number(r.sent),
        failed: Number(r.failed),
        avgRelevance: NUM(r.avg_relevance),
      })),
      rejectReasons: reasons.map((r) => ({ reason: r.reason, count: r.n })),
      events: events.map(toEvent),
      lastActivityAt: ISO(last?.at),
    }
    return result
  },

  async previewNeurocomment(input) {
    const post = String(input?.post ?? '').trim()
    if (post.length < 10) throw new ServiceError('Вставьте текст поста (от 10 символов)', 'post')
    const problem = aiProblem(await loadAiConfig())
    if (problem) throw new ServiceError(problem)
    assertId(input?.campaignId, 'Проект')
    const saved = await loadNcSettings(input.campaignId)
    if (!saved) throw new ServiceError('Проект нейрокомментинга не найден')
    const o = input?.settings ?? {}
    const brief = {
      ...saved,
      profile: o.profile ? validateProfile(o.profile) : saved.profile,
      prompt: o.prompt !== undefined ? text(o.prompt, 4000, 'Дополнительные указания', 'prompt') : saved.prompt,
      model: o.model !== undefined ? String(o.model).trim() : saved.model,
      minQuality: o.minQuality !== undefined ? intIn(o.minQuality, 'minQuality', 'Порог качества', 0, 100) : saved.minQuality,
      minRelevance: o.minRelevance !== undefined ? intIn(o.minRelevance, 'minRelevance', 'Порог релевантности', 0, 100) : saved.minRelevance,
      variantsCount: o.variantsCount !== undefined ? intIn(o.variantsCount, 'variantsCount', 'Число вариантов', 1, 5) : saved.variantsCount,
    }
    const history = (await q<{ comment_text: string }>(`select comment_text from neurocomment_comments where status = 'sent' and comment_text is not null order by sent_at desc limit 15`)).map(
      (r) => r.comment_text,
    )
    const ctx = { channelTitle: String(input?.channelTitle ?? '').trim() || 'Канал', post: post.slice(0, 4000), discussion: [], history }
    try {
      const analysis = await analyzePost(brief, ctx)
      const passed = !analysis.spam && analysis.suitable && analysis.canEngage && analysis.relevance >= brief.minRelevance
      const gen = await generateVariants(brief, ctx, analysis)
      const checks = gen.variants.length ? await checkQuality(brief, ctx, gen.variants.map((v) => v.text)) : []
      return { analysis, passed, variants: gen.variants.map((v, i) => ({ ...v, quality: checks[i] })) }
    } catch (err) {
      throw new ServiceError(`Пробный прогон не удался: ${errorText(err)}`)
    }
  },
}
