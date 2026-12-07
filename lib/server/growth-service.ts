import 'server-only'
import { ServiceError } from '../api/service'
import type {
  BaseCampaign,
  BaseCampaignInput,
  CategoryGrowth,
  GrowthApi,
  InviteStatus,
  LeadBase,
  LeadPair,
  LeadTag,
  SortedLead,
  VkAccount,
  VkLeadStatus,
  VkRole,
  VkSource,
} from '../api/growth'
import {
  isModelId,
  normalizeBaseCheck,
  normalizeInvite,
  normalizeLeadAnalysis,
  normalizePhone,
  normalizeVk,
  parseBaseEntry,
  parseTelegramTarget,
} from '../growth-settings'
import { decryptSession, encryptSession } from '../runtime/crypto'
import { errorText } from '../runtime/events'
import { writeBaseMessage } from '../runtime/growth'
import { mask } from '../runtime/secrets'
import { runVk, vkCall } from '../runtime/vk'
import { CATEGORY_MODULES, type CategoryModule, type ID } from '../types'
import { currentAdminName } from './admin-context'
import { q, q1, tx } from './db'

type Row = Record<string, unknown>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
const VK_ROLES: VkRole[] = ['parser', 'sender', 'spammer']
const STATUSES: InviteStatus[] = ['pending', 'done', 'failed', 'skipped']

function assertUuid(v: unknown, what: string): asserts v is ID {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ServiceError(`${what}: некорректный идентификатор`)
}

const pageOf = (p: unknown, size = 25) => {
  const page = Math.max(1, Math.floor(Number(p) || 1))
  return { page, pageSize: size, offset: (page - 1) * size }
}

const MODULE_LABEL: Record<CategoryModule, string> = {
  replies: 'Ответы авторам',
  bot: 'Бот и группы',
  neurocommenting: 'Нейрокомментинг',
  invite: 'Инвайтинг',
  vk: 'ВКонтакте',
}

/** What "disconnect" switches off. Settings themselves are kept, so reconnecting restores them. */
const MODULE_OFF_SQL: Record<CategoryModule, string[]> = {
  replies: [`update categories set reply_enabled = false, dialog = jsonb_set(coalesce(dialog, '{}'::jsonb), '{enabled}', 'false') where id = $1`],
  bot: [`update categories set bot_send_keywords = false, bot_send_applications = false, bot_send_replies = false where id = $1`],
  neurocommenting: [`update neurocomment_campaigns set enabled = false, updated_at = now() where category_id = $1`],
  invite: [
    `update categories set invite_settings = jsonb_set(coalesce(invite_settings, '{}'::jsonb), '{enabled}', 'false') where id = $1`,
    `update categories set invite_settings = jsonb_set(invite_settings, '{joinActivity,enabled}', 'false') where id = $1 and jsonb_typeof(invite_settings->'joinActivity') = 'object'`,
    `update categories set invite_settings = jsonb_set(invite_settings, '{chatAuthors,enabled}', 'false') where id = $1 and jsonb_typeof(invite_settings->'chatAuthors') = 'object'`,
  ],
  vk: [`update categories set vk_settings = jsonb_set(coalesce(vk_settings, '{}'::jsonb), '{enabled}', 'false') where id = $1`],
}

async function requireCategory(id: unknown) {
  assertUuid(id, 'Категория')
  const row = await q1<Row>('select id, name, lead_analysis, base_check, invite_settings, vk_settings from categories where id = $1', [id])
  if (!row) throw new ServiceError('Категория не найдена')
  return row
}

const growthOf = (r: Row): CategoryGrowth => ({
  leadAnalysis: normalizeLeadAnalysis(r.lead_analysis),
  baseCheck: normalizeBaseCheck(r.base_check),
  invite: normalizeInvite(r.invite_settings),
  vk: normalizeVk(r.vk_settings),
})

const ANALYSIS_TAG_SQL: Record<LeadTag, string> = {
  buy: `(a.analysis->>'wantsToBuy')::boolean is true`,
  call: `(a.analysis->>'wantsCall')::boolean is true`,
  irrelevant: `(a.analysis->>'irrelevant')::boolean is true`,
  buyer: `a.analysis->>'side' = 'buyer'`,
  seller: `a.analysis->>'side' = 'seller'`,
  base: `a.base_hit is not null`,
  pending: `a.analysis is null and a.base_hit is null and a.analysis_error is null`,
}

function mapLead(r: Row): SortedLead {
  return {
    applicationId: r.id as ID,
    messageId: r.message_id as ID,
    categoryId: (r.category_id as ID | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    chatTitle: String(r.chat_title ?? ''),
    authorName: String(r.author_name ?? ''),
    authorUsername: (r.author_username as string | null) ?? null,
    text: String(r.text ?? ''),
    status: String(r.status),
    analysis: (r.analysis as SortedLead['analysis']) ?? null,
    analysisError: (r.analysis_error as string | null) ?? null,
    baseHit: (r.base_hit as string | null) ?? null,
    createdAt: ISO(r.created_at)!,
  }
}

function mapBase(r: Row): LeadBase {
  return {
    id: r.id as ID,
    name: String(r.name),
    note: String(r.note ?? ''),
    counts: { username: Number(r.n_username ?? 0), phone: Number(r.n_phone ?? 0), user_id: Number(r.n_user_id ?? 0) },
    createdAt: ISO(r.created_at)!,
    updatedAt: ISO(r.updated_at)!,
  }
}

const BASE_SELECT = `
  select b.*,
    (select count(*) from lead_base_entries e where e.base_id = b.id and e.kind = 'username')::int as n_username,
    (select count(*) from lead_base_entries e where e.base_id = b.id and e.kind = 'phone')::int as n_phone,
    (select count(*) from lead_base_entries e where e.base_id = b.id and e.kind = 'user_id')::int as n_user_id
  from lead_bases b`

const CAMPAIGN_SELECT = `
  select c.*, b.name as base_name,
    (select count(*) filter (where t.status = 'pending')::int from base_campaign_targets t where t.campaign_id = c.id) as n_pending,
    (select count(*) filter (where t.status = 'done')::int from base_campaign_targets t where t.campaign_id = c.id) as n_done,
    (select count(*) filter (where t.status = 'failed')::int from base_campaign_targets t where t.campaign_id = c.id) as n_failed,
    (select count(*) filter (where t.status = 'skipped')::int from base_campaign_targets t where t.campaign_id = c.id) as n_skipped
  from base_campaigns c join lead_bases b on b.id = c.base_id`

function mapCampaign(r: Row): BaseCampaign {
  return {
    id: r.id as ID,
    name: String(r.name),
    baseId: r.base_id as ID,
    baseName: String(r.base_name ?? ''),
    mode: r.mode === 'invite' ? 'invite' : 'message',
    accountIds: (r.account_ids as ID[]) ?? [],
    template: String(r.template ?? ''),
    prompt: String(r.prompt ?? ''),
    model: String(r.model ?? ''),
    target: String(r.target ?? ''),
    dailyLimitPerAccount: Number(r.daily_limit_per_account),
    delayMinSeconds: Number(r.delay_min_seconds),
    delayMaxSeconds: Number(r.delay_max_seconds),
    enabled: !!r.enabled,
    stats: { pending: Number(r.n_pending ?? 0), done: Number(r.n_done ?? 0), failed: Number(r.n_failed ?? 0), skipped: Number(r.n_skipped ?? 0) },
    createdAt: ISO(r.created_at)!,
    updatedAt: ISO(r.updated_at)!,
  }
}

function mapVkAccount(r: Row): VkAccount {
  let tokenHint = '—'
  try {
    tokenHint = mask(decryptSession(String(r.token_encrypted)))
  } catch {
    tokenHint = 'не расшифровывается — проверьте SESSION_ENCRYPTION_KEY'
  }
  return {
    id: r.id as ID,
    name: String(r.name),
    vkUserId: r.vk_user_id ? Number(r.vk_user_id) : null,
    roles: ((r.roles as string[]) ?? []).filter((x): x is VkRole => VK_ROLES.includes(x as VkRole)),
    status: r.status as VkAccount['status'],
    lastError: (r.last_error as string | null) ?? null,
    lastUsedAt: ISO(r.last_used_at),
    tokenHint,
    createdAt: ISO(r.created_at)!,
  }
}

function cleanRoles(roles: unknown): VkRole[] {
  const list = Array.isArray(roles) ? roles.filter((x): x is VkRole => VK_ROLES.includes(x as VkRole)) : []
  if (!list.length) throw new ServiceError('Выберите хотя бы одну роль VK-аккаунта', 'roles')
  return [...new Set(list)]
}

/** Accepts a raw token or the whole redirect URL from the VK OAuth page (…#access_token=…). */
function extractVkToken(raw: string) {
  const v = raw.trim()
  const m = v.match(/access_token=([^&\s]+)/)
  const token = m ? m[1] : v
  if (!/^[\w.-]{20,400}$/.test(token)) throw new ServiceError('Это не похоже на токен ВКонтакте: вставьте токен или всю ссылку с access_token=…', 'token')
  return token
}

async function verifyVkToken(token: string) {
  try {
    const users = await vkCall<{ id: number; first_name: string; last_name: string }[]>(token, 'users.get')
    if (!users?.[0]) throw new Error('VK не вернул пользователя')
    return users[0]
  } catch (err) {
    throw new ServiceError(`Токен не принят ВКонтакте: ${errorText(err)}`, 'token')
  }
}

function parseVkSource(line: string) {
  const v = line.trim()
  if (!v) return null
  const url = v.match(/vk\.(?:com|ru)\/([\w.]+)/i)
  const name = (url ? url[1] : v.replace(/^@/, '')).toLowerCase()
  if (/^wall-?\d+/.test(name)) return null
  return /^[a-z0-9_.]{2,64}$/.test(name) ? name : null
}

export const growthService: GrowthApi = {
  // ───── Category settings ─────
  async getCategoryGrowth(categoryId) {
    return growthOf(await requireCategory(categoryId))
  },

  async updateCategoryGrowth(categoryId, patch) {
    const row = await requireCategory(categoryId)
    const next = growthOf(row)
    if (patch.leadAnalysis) {
      const raw = patch.leadAnalysis
      if (raw.model?.trim() && !isModelId(raw.model.trim())) throw new ServiceError('Укажите модель в формате провайдер/модель', 'leadModel')
      next.leadAnalysis = normalizeLeadAnalysis(raw)
    }
    if (patch.baseCheck) {
      next.baseCheck = normalizeBaseCheck(patch.baseCheck)
      if (next.baseCheck.enabled && !next.baseCheck.baseIds.length) throw new ServiceError('Выберите хотя бы одну базу для проверки', 'baseIds')
    }
    if (patch.invite) {
      next.invite = normalizeInvite(patch.invite)
      if (next.invite.enabled && !parseTelegramTarget(next.invite.target)) throw new ServiceError('Укажите @username или ссылку t.me канала или чата', 'inviteTarget')
      if (next.invite.enabled && next.invite.mode === 'link' && !next.invite.linkMessage.trim()) throw new ServiceError('Введите текст приглашения', 'linkMessage')
      if (patch.invite.joinActivity?.model?.trim() && !isModelId(patch.invite.joinActivity.model.trim())) throw new ServiceError('Модель комментариев: формат провайдер/модель', 'joinModel')
    }
    if (patch.vk) {
      if (patch.vk.model?.trim() && !isModelId(patch.vk.model.trim())) throw new ServiceError('Модель ВК: формат провайдер/модель', 'vkModel')
      next.vk = normalizeVk(patch.vk)
      if (next.vk.replyMode !== 'none' && next.vk.replySource === 'template' && !next.vk.template.trim()) throw new ServiceError('Введите шаблон ответа ВК', 'vkTemplate')
    }
    await q(
      `update categories set lead_analysis = $2::jsonb, base_check = $3::jsonb, invite_settings = $4::jsonb, vk_settings = $5::jsonb, updated_at = now() where id = $1`,
      [categoryId, JSON.stringify(next.leadAnalysis), JSON.stringify(next.baseCheck), JSON.stringify(next.invite), JSON.stringify(next.vk)],
    )
    return next
  },

  async setCategoryModule(categoryId, module, enabled) {
    await requireCategory(categoryId)
    if (!(CATEGORY_MODULES as readonly string[]).includes(module)) throw new ServiceError('Неизвестная функция')
    return tx(async (client) => {
      const row = await client.query<{ modules: string[] }>(
        enabled
          ? `update categories set modules = array_append(array_remove(modules, $2), $2), updated_at = now() where id = $1 returning modules`
          : `update categories set modules = array_remove(modules, $2), updated_at = now() where id = $1 returning modules`,
        [categoryId, module],
      )
      if (!enabled) {
        const off = MODULE_OFF_SQL[module]
        for (const sql of off) await client.query(sql, [categoryId])
      }
      await client.query('insert into category_changes (category_id, author, summary) values ($1, $2, $3)', [
        categoryId,
        currentAdminName(),
        `${enabled ? 'Подключена' : 'Отключена'} функция «${MODULE_LABEL[module]}»`,
      ])
      const modules = row.rows[0]?.modules ?? []
      return { modules: CATEGORY_MODULES.filter((m) => modules.includes(m)) }
    })
  },

  // ───── Lead sorting ─────
  async getLeadSortingStats(query) {
    const params: unknown[] = []
    let where = `a.created_at > now() - interval '30 days'`
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where += ` and a.category_id = $1`
    }
    const r = await q1<Row>(
      `select count(*)::int as total,
         count(*) filter (where a.analysis is not null or a.base_hit is not null)::int as analyzed,
         count(*) filter (where ${ANALYSIS_TAG_SQL.pending} and (c.lead_analysis->>'enabled')::boolean is true)::int as pending,
         count(*) filter (where ${ANALYSIS_TAG_SQL.buy})::int as buy,
         count(*) filter (where ${ANALYSIS_TAG_SQL.call})::int as call,
         count(*) filter (where ${ANALYSIS_TAG_SQL.irrelevant})::int as irrelevant,
         count(*) filter (where ${ANALYSIS_TAG_SQL.buyer})::int as buyer,
         count(*) filter (where ${ANALYSIS_TAG_SQL.seller})::int as seller,
         count(*) filter (where ${ANALYSIS_TAG_SQL.base})::int as base
       from applications a left join categories c on c.id = a.category_id where ${where}`,
      params,
    )
    const pairs = await q1<{ n: number }>(
      `select count(*)::int as n from lead_pairs where status = 'new' ${query.categoryId ? 'and category_id = $1' : ''}`,
      params,
    )
    return {
      total: Number(r?.total ?? 0),
      analyzed: Number(r?.analyzed ?? 0),
      pending: Number(r?.pending ?? 0),
      buy: Number(r?.buy ?? 0),
      call: Number(r?.call ?? 0),
      irrelevant: Number(r?.irrelevant ?? 0),
      buyer: Number(r?.buyer ?? 0),
      seller: Number(r?.seller ?? 0),
      base: Number(r?.base ?? 0),
      pairs: pairs?.n ?? 0,
    }
  },

  async listSortedLeads(query) {
    const { page, pageSize, offset } = pageOf(query.page, Math.min(100, Math.max(10, Number(query.pageSize) || 25)))
    const params: unknown[] = []
    const where: string[] = []
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where.push(`a.category_id = $${params.length}`)
    }
    if (query.tag) {
      if (!(query.tag in ANALYSIS_TAG_SQL)) throw new ServiceError('Неизвестный признак')
      where.push(ANALYSIS_TAG_SQL[query.tag])
    } else {
      where.push(`(a.analysis is not null or a.base_hit is not null or a.analysis_error is not null)`)
    }
    const sql = `where ${where.join(' and ')}`
    const [rows, total] = await Promise.all([
      q<Row>(
        `select a.id, a.message_id, a.category_id, a.status, a.analysis, a.analysis_error, a.base_hit, a.created_at,
                c.name as category_name, ch.title as chat_title, m.author_name, m.author_username, m.text
         from applications a join incoming_messages m on m.id = a.message_id
         left join categories c on c.id = a.category_id left join telegram_chats ch on ch.id = a.chat_id
         ${sql} order by a.created_at desc limit ${pageSize} offset ${offset}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from applications a ${sql}`, params),
    ])
    return { items: rows.map(mapLead), total: total?.n ?? 0, page, pageSize }
  },

  async reanalyzeLeads(categoryId, days) {
    await requireCategory(categoryId)
    const d = Math.min(7, Math.max(1, Math.floor(Number(days) || 1)))
    const rows = await q(
      `update applications set analyzed_at = null, analysis = null, analysis_error = null, base_hit = null
       where category_id = $1 and created_at > now() - make_interval(days => $2) returning id`,
      [categoryId, d],
    )
    return { queued: rows.length }
  },

  async listLeadPairs(query) {
    const { page, pageSize, offset } = pageOf(query.page)
    const params: unknown[] = []
    const where: string[] = []
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where.push(`p.category_id = $${params.length}`)
    }
    if (query.status) {
      if (!['new', 'contacted', 'dismissed'].includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where.push(`p.status = $${params.length}`)
    }
    const sql = where.length ? `where ${where.join(' and ')}` : ''
    const side = (alias: string) => `
      ${alias}a.id as ${alias}id, ${alias}m.author_name as ${alias}name, ${alias}m.author_username as ${alias}username,
      ${alias}m.text as ${alias}text, ${alias}ch.title as ${alias}chat`
    const [rows, total] = await Promise.all([
      q<Row>(
        `select p.*, c.name as category_name, ${side('b_')}, ${side('s_')}
         from lead_pairs p left join categories c on c.id = p.category_id
         join applications b_a on b_a.id = p.buyer_application_id join incoming_messages b_m on b_m.id = b_a.message_id
         left join telegram_chats b_ch on b_ch.id = b_a.chat_id
         join applications s_a on s_a.id = p.seller_application_id join incoming_messages s_m on s_m.id = s_a.message_id
         left join telegram_chats s_ch on s_ch.id = s_a.chat_id
         ${sql} order by p.created_at desc limit ${pageSize} offset ${offset}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from lead_pairs p ${sql}`, params),
    ])
    const party = (r: Row, p: string) => ({
      applicationId: r[`${p}id`] as ID,
      authorName: String(r[`${p}name`] ?? ''),
      authorUsername: (r[`${p}username`] as string | null) ?? null,
      text: String(r[`${p}text`] ?? ''),
      chatTitle: String(r[`${p}chat`] ?? ''),
    })
    const items: LeadPair[] = rows.map((r) => ({
      id: r.id as ID,
      categoryName: (r.category_name as string | null) ?? null,
      score: Number(r.score),
      reason: String(r.reason ?? ''),
      status: r.status as LeadPair['status'],
      buyer: party(r, 'b_'),
      seller: party(r, 's_'),
      createdAt: ISO(r.created_at)!,
    }))
    return { items, total: total?.n ?? 0, page, pageSize }
  },

  async setLeadPairStatus(id, status) {
    assertUuid(id, 'Пара')
    if (!['new', 'contacted', 'dismissed'].includes(status)) throw new ServiceError('Неизвестный статус')
    await q('update lead_pairs set status = $2 where id = $1', [id, status])
  },

  // ───── Invites ─────
  async listInviteTasks(query) {
    const { page, pageSize, offset } = pageOf(query.page)
    const params: unknown[] = []
    const where: string[] = []
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where.push(`t.category_id = $${params.length}`)
    }
    if (query.status) {
      if (!STATUSES.includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where.push(`t.status = $${params.length}`)
    }
    const sql = where.length ? `where ${where.join(' and ')}` : ''
    const [rows, total] = await Promise.all([
      q<Row>(
        `select t.*, c.name as category_name, ac.display_name as account_name, m.author_name, m.author_username
         from invite_tasks t left join applications a on a.id = t.application_id
         join incoming_messages m on m.id = coalesce(t.message_id, a.message_id)
         left join categories c on c.id = t.category_id left join telegram_accounts ac on ac.id = t.account_id
         ${sql} order by coalesce(t.done_at, t.created_at) desc limit ${pageSize} offset ${offset}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from invite_tasks t ${sql}`, params),
    ])
    return {
      items: rows.map((r) => ({
        id: r.id as ID,
        categoryName: (r.category_name as string | null) ?? null,
        authorName: String(r.author_name ?? ''),
        authorUsername: (r.author_username as string | null) ?? null,
        target: String(r.target),
        mode: r.mode === 'add' ? ('add' as const) : ('link' as const),
        source: r.source === 'chat' ? ('chat' as const) : ('lead' as const),
        accountName: (r.account_name as string | null) ?? null,
        status: r.status as InviteStatus,
        error: (r.error as string | null) ?? null,
        attempts: Number(r.attempts ?? 0),
        nextAttemptAt: ISO(r.next_attempt_at)!,
        doneAt: ISO(r.done_at),
        createdAt: ISO(r.created_at)!,
      })),
      total: total?.n ?? 0,
      page,
      pageSize,
    }
  },

  async retryInviteTask(id) {
    assertUuid(id, 'Задача')
    await q(`update invite_tasks set status = 'pending', attempts = 0, error = null, next_attempt_at = now(), done_at = null where id = $1`, [id])
  },

  async inviteExistingLeads(categoryId, days) {
    const row = await requireCategory(categoryId)
    const s = normalizeInvite(row.invite_settings)
    if (!s.enabled || !s.target) throw new ServiceError('Сначала включите инвайт и укажите, куда приглашать')
    const d = Math.min(30, Math.max(1, Math.floor(Number(days) || 1)))
    const rows = await q(
      `insert into invite_tasks (category_id, application_id, target, mode, author_key)
       select distinct on (coalesce(m.author_telegram_id, a.id::text)) a.category_id, a.id, $2, $3,
              coalesce(m.author_telegram_id, '@' || lower(nullif(m.author_username, '')))
       from applications a join incoming_messages m on m.id = a.message_id
       where a.category_id = $1 and a.created_at > now() - make_interval(days => $4) and a.status <> 'dismissed'
         and ($5 = false or (a.analysis->>'wantsToBuy')::boolean is true)
       order by coalesce(m.author_telegram_id, a.id::text), a.created_at desc
       on conflict do nothing returning id`,
      [categoryId, s.target, s.mode, d, s.onlyWantsToBuy],
    )
    return { queued: rows.length }
  },

  async listJoinActivity(query) {
    const params: unknown[] = []
    let where = `ca.activity_at is not null`
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where += ` and cc.category_id = $1`
    }
    const rows = await q<Row>(
      `select ca.catalog_chat_id, ca.joined_at, ca.activity_at, ca.activity_note, coalesce(cc.title, cc.link) as chat_title, ac.display_name as account_name
       from catalog_assignments ca join catalog_chats cc on cc.id = ca.catalog_chat_id join telegram_accounts ac on ac.id = ca.account_id
       where ${where} order by ca.activity_at desc limit 50`,
      params,
    )
    return rows.map((r) => ({
      catalogChatId: r.catalog_chat_id as ID,
      chatTitle: String(r.chat_title ?? ''),
      accountName: String(r.account_name ?? ''),
      joinedAt: ISO(r.joined_at),
      activityAt: ISO(r.activity_at),
      note: (r.activity_note as string | null) ?? null,
    }))
  },

  // ───── Bases ─────
  async listLeadBases() {
    return (await q<Row>(`${BASE_SELECT} order by b.created_at desc`)).map(mapBase)
  },

  async saveLeadBase(id, input) {
    const name = String(input.name ?? '').trim().slice(0, 120)
    if (!name) throw new ServiceError('Введите название базы', 'name')
    const note = String(input.note ?? '').slice(0, 1000)
    let baseId = id
    if (id) {
      assertUuid(id, 'База')
      await q('update lead_bases set name = $2, note = $3, updated_at = now() where id = $1', [id, name, note])
    } else {
      baseId = (await q1<{ id: ID }>('insert into lead_bases (name, note) values ($1, $2) returning id', [name, note]))!.id
    }
    const row = await q1<Row>(`${BASE_SELECT} where b.id = $1`, [baseId])
    if (!row) throw new ServiceError('База не найдена')
    return mapBase(row)
  },

  async deleteLeadBase(id) {
    assertUuid(id, 'База')
    await q('delete from lead_bases where id = $1', [id])
  },

  async addBaseEntries(baseId, text) {
    assertUuid(baseId, 'База')
    if (!(await q1('select 1 from lead_bases where id = $1', [baseId]))) throw new ServiceError('База не найдена')
    const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    if (lines.length > 50_000) throw new ServiceError('За раз — не больше 50 000 строк')
    const invalid: string[] = []
    const entries = new Map<string, { kind: string; value: string; note: string }>()
    for (const line of lines) {
      const e = parseBaseEntry(line)
      if (!e) invalid.push(line)
      else entries.set(`${e.kind}:${e.value}`, e)
    }
    let added = 0
    const list = [...entries.values()]
    await tx(async (c) => {
      for (let i = 0; i < list.length; i += 1000) {
        const chunk = list.slice(i, i + 1000)
        const res = await c.query(
          `insert into lead_base_entries (base_id, kind, value, note)
           select $1, k, v, n from unnest($2::text[], $3::text[], $4::text[]) as x(k, v, n)
           on conflict (base_id, kind, value) do nothing`,
          [baseId, chunk.map((e) => e.kind), chunk.map((e) => e.value), chunk.map((e) => e.note)],
        )
        added += res.rowCount ?? 0
      }
      await c.query('update lead_bases set updated_at = now() where id = $1', [baseId])
    })
    return { added, duplicates: lines.length - invalid.length - added, invalid: invalid.slice(0, 50) }
  },

  async listBaseEntries(baseId, query) {
    assertUuid(baseId, 'База')
    const { page, pageSize, offset } = pageOf(query.page, 50)
    const params: unknown[] = [baseId]
    let where = 'base_id = $1'
    const search = String(query.search ?? '').trim().toLowerCase().replace(/^@/, '')
    if (search) {
      params.push(`%${search.replace(/[%_\\]/g, '\\$&')}%`)
      where += ` and (value ilike $2 or note ilike $2)`
    }
    const [rows, total] = await Promise.all([
      q<Row>(`select * from lead_base_entries where ${where} order by created_at desc limit ${pageSize} offset ${offset}`, params),
      q1<{ n: number }>(`select count(*)::int as n from lead_base_entries where ${where}`, params),
    ])
    return {
      items: rows.map((r) => ({ id: r.id as ID, kind: r.kind as 'username', value: String(r.value), note: String(r.note ?? ''), createdAt: ISO(r.created_at)! })),
      total: total?.n ?? 0,
      page,
      pageSize,
    }
  },

  async deleteBaseEntry(id) {
    assertUuid(id, 'Запись')
    await q('delete from lead_base_entries where id = $1', [id])
  },

  async searchInBases(value) {
    const raw = String(value ?? '').trim()
    if (!raw) return []
    const entry = parseBaseEntry(raw)
    const phone = normalizePhone(raw)
    const pairs: [string, string][] = []
    if (entry) pairs.push([entry.kind, entry.value])
    if (phone && entry?.kind !== 'phone') pairs.push(['phone', phone])
    if (/^\d{5,15}$/.test(raw)) pairs.push(['user_id', raw])
    if (!pairs.length) throw new ServiceError('Введите номер телефона, @username или ID')
    const rows = await q<Row>(
      `select e.*, b.name as base_name from lead_base_entries e join lead_bases b on b.id = e.base_id
       join unnest($1::text[], $2::text[]) as x(k, v) on x.k = e.kind and x.v = e.value order by b.name limit 50`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])],
    )
    return rows.map((r) => ({ baseId: r.base_id as ID, baseName: String(r.base_name), kind: r.kind as 'phone', value: String(r.value), note: String(r.note ?? '') }))
  },

  // ───── Campaigns ─────
  async listBaseCampaigns() {
    return (await q<Row>(`${CAMPAIGN_SELECT} order by c.created_at desc`)).map(mapCampaign)
  },

  async saveBaseCampaign(id, input: BaseCampaignInput) {
    const name = String(input.name ?? '').trim().slice(0, 120)
    if (!name) throw new ServiceError('Введите название рассылки', 'name')
    assertUuid(input.baseId, 'База')
    if (!(await q1('select 1 from lead_bases where id = $1', [input.baseId]))) throw new ServiceError('База не найдена', 'baseId')
    const mode = input.mode === 'invite' ? 'invite' : 'message'
    const accountIds = [...new Set((input.accountIds ?? []).filter((x) => UUID_RE.test(String(x))))]
    if (!accountIds.length) throw new ServiceError('Выберите аккаунты для рассылки', 'accountIds')
    const target = String(input.target ?? '').trim()
    if (mode === 'invite' && !parseTelegramTarget(target)) throw new ServiceError('Укажите канал или чат: @username или ссылку t.me', 'target')
    const template = String(input.template ?? '').slice(0, 2000)
    const prompt = String(input.prompt ?? '').slice(0, 4000)
    if (mode === 'message' && !template.trim() && !prompt.trim()) throw new ServiceError('Введите шаблон сообщения или промпт для AI', 'template')
    const model = String(input.model ?? '').trim()
    if (model && !isModelId(model)) throw new ServiceError('Модель: формат провайдер/модель', 'model')
    const limit = Math.floor(Number(input.dailyLimitPerAccount))
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ServiceError('Лимит на аккаунт: от 1 до 200 в сутки', 'dailyLimitPerAccount')
    const dMin = Math.floor(Number(input.delayMinSeconds))
    const dMax = Math.floor(Number(input.delayMaxSeconds))
    if (!(dMin >= 10 && dMax >= dMin && dMax <= 86_400)) throw new ServiceError('Пауза: от 10 с, «до» не меньше «от»', 'delayMinSeconds')
    const params = [name, input.baseId, mode, accountIds, template, prompt, model, target, limit, dMin, dMax, !!input.enabled]
    let campaignId = id
    if (id) {
      assertUuid(id, 'Рассылка')
      await q(
        `update base_campaigns set name = $2, base_id = $3, mode = $4, account_ids = $5::uuid[], template = $6, prompt = $7, model = $8, target = $9,
           daily_limit_per_account = $10, delay_min_seconds = $11, delay_max_seconds = $12, enabled = $13, updated_at = now() where id = $1`,
        [id, ...params],
      )
    } else {
      campaignId = (
        await q1<{ id: ID }>(
          `insert into base_campaigns (name, base_id, mode, account_ids, template, prompt, model, target, daily_limit_per_account, delay_min_seconds, delay_max_seconds, enabled)
           values ($1, $2, $3, $4::uuid[], $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
          params,
        )
      )!.id
    }
    await q(`insert into base_campaign_targets (campaign_id, entry_id) select $1, e.id from lead_base_entries e where e.base_id = $2 on conflict do nothing`, [
      campaignId,
      input.baseId,
    ])
    const row = await q1<Row>(`${CAMPAIGN_SELECT} where c.id = $1`, [campaignId])
    return mapCampaign(row!)
  },

  async deleteBaseCampaign(id) {
    assertUuid(id, 'Рассылка')
    await q('delete from base_campaigns where id = $1', [id])
  },

  async listCampaignTargets(campaignId, query) {
    assertUuid(campaignId, 'Рассылка')
    const { page, pageSize, offset } = pageOf(query.page, 50)
    const params: unknown[] = [campaignId]
    let where = 't.campaign_id = $1'
    if (query.status) {
      if (!STATUSES.includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where += ' and t.status = $2'
    }
    const [rows, total] = await Promise.all([
      q<Row>(
        `select t.*, e.kind, e.value, a.display_name as account_name from base_campaign_targets t
         join lead_base_entries e on e.id = t.entry_id left join telegram_accounts a on a.id = t.account_id
         where ${where} order by t.done_at desc nulls last, t.created_at limit ${pageSize} offset ${offset}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from base_campaign_targets t where ${where}`, params),
    ])
    return {
      items: rows.map((r) => ({
        entryId: r.entry_id as ID,
        kind: r.kind as 'phone',
        value: String(r.value),
        status: r.status as InviteStatus,
        accountName: (r.account_name as string | null) ?? null,
        text: (r.text as string | null) ?? null,
        error: (r.error as string | null) ?? null,
        doneAt: ISO(r.done_at),
      })),
      total: total?.n ?? 0,
      page,
      pageSize,
    }
  },

  async previewBaseMessage(input) {
    const model = String(input.model ?? '').trim()
    if (model && !isModelId(model)) throw new ServiceError('Модель: формат провайдер/модель', 'model')
    if (!String(input.template ?? '').trim() && !String(input.prompt ?? '').trim()) throw new ServiceError('Введите шаблон или промпт', 'template')
    const sample = String(input.sample ?? '').trim() || 'Анна Петрова'
    try {
      return { text: await writeBaseMessage({ prompt: String(input.prompt ?? ''), template: String(input.template ?? ''), model }, { name: sample, username: null }) }
    } catch (err) {
      throw new ServiceError(`AI не ответил: ${errorText(err)}`)
    }
  },

  // ───── VK ─────
  async listVkAccounts() {
    return (await q<Row>('select * from vk_accounts order by created_at')).map(mapVkAccount)
  },

  async addVkAccount(input) {
    const token = extractVkToken(String(input.token ?? ''))
    const roles = cleanRoles(input.roles)
    const user = await verifyVkToken(token)
    const name = String(input.name ?? '').trim().slice(0, 120) || `${user.first_name} ${user.last_name}`.trim()
    const row = await q1<Row>(
      `insert into vk_accounts (name, token_encrypted, vk_user_id, roles) values ($1, $2, $3, $4::text[]) returning *`,
      [name, encryptSession(token), user.id, roles],
    )
    return mapVkAccount(row!)
  },

  async updateVkAccount(id, input) {
    assertUuid(id, 'VK-аккаунт')
    const cur = await q1<Row>('select * from vk_accounts where id = $1', [id])
    if (!cur) throw new ServiceError('VK-аккаунт не найден')
    const name = input.name !== undefined ? String(input.name).trim().slice(0, 120) || String(cur.name) : String(cur.name)
    const roles = input.roles !== undefined ? cleanRoles(input.roles) : (cur.roles as string[])
    let status = String(cur.status)
    let tokenEnc = String(cur.token_encrypted)
    let vkUserId = cur.vk_user_id
    if (input.token) {
      const token = extractVkToken(input.token)
      const user = await verifyVkToken(token)
      tokenEnc = encryptSession(token)
      vkUserId = user.id
      status = 'active'
    }
    if (input.status === 'active' || input.status === 'disabled') status = input.status
    const row = await q1<Row>(
      `update vk_accounts set name = $2, roles = $3::text[], status = $4, token_encrypted = $5, vk_user_id = $6,
         last_error = case when $4 = 'active' and $7 then null else last_error end where id = $1 returning *`,
      [id, name, roles, status, tokenEnc, vkUserId, !!input.token || input.status === 'active'],
    )
    return mapVkAccount(row!)
  },

  async deleteVkAccount(id) {
    assertUuid(id, 'VK-аккаунт')
    await q('delete from vk_accounts where id = $1', [id])
  },

  async listVkSources(query) {
    const params: unknown[] = []
    let where = ''
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where = 'where s.category_id = $1'
    }
    const rows = await q<Row>(
      `select s.*, c.name as category_name, (select count(*)::int from vk_leads l where l.source_id = s.id and l.status <> 'rejected') as leads
       from vk_sources s join categories c on c.id = s.category_id ${where} order by c.name, s.created_at`,
      params,
    )
    return rows.map(
      (r): VkSource => ({
        id: r.id as ID,
        categoryId: r.category_id as ID,
        categoryName: String(r.category_name),
        screenName: String(r.screen_name),
        groupId: r.group_id ? Number(r.group_id) : null,
        title: (r.title as string | null) ?? null,
        includeComments: !!r.include_comments,
        status: r.status as VkSource['status'],
        lastError: (r.last_error as string | null) ?? null,
        lastCheckedAt: ISO(r.last_checked_at),
        leads: Number(r.leads ?? 0),
      }),
    )
  },

  async addVkSources(categoryId, input) {
    await requireCategory(categoryId)
    const lines = String(input.text ?? '').split(/[\r\n,]+/).map((l) => l.trim()).filter(Boolean)
    if (!lines.length) throw new ServiceError('Вставьте ссылки на группы ВКонтакте', 'text')
    if (lines.length > 500) throw new ServiceError('За раз — не больше 500 групп')
    const invalid: string[] = []
    const names = new Set<string>()
    for (const l of lines) {
      const n = parseVkSource(l)
      if (n) names.add(n)
      else invalid.push(l)
    }
    let added = 0
    for (const n of names) {
      const res = await q(
        `insert into vk_sources (category_id, screen_name, include_comments) values ($1, $2, $3) on conflict (category_id, screen_name) do nothing returning id`,
        [categoryId, n, !!input.includeComments],
      )
      added += res.length
    }
    return { added, invalid }
  },

  async updateVkSource(id, input) {
    assertUuid(id, 'Источник')
    if (input.includeComments !== undefined) await q('update vk_sources set include_comments = $2 where id = $1', [id, !!input.includeComments])
    if (input.status === 'active' || input.status === 'paused') await q(`update vk_sources set status = $2, last_error = null where id = $1`, [id, input.status])
  },

  async deleteVkSource(id) {
    assertUuid(id, 'Источник')
    await q('delete from vk_sources where id = $1', [id])
  },

  async listVkLeads(query) {
    const { page, pageSize, offset } = pageOf(query.page)
    const params: unknown[] = []
    const where: string[] = []
    if (query.categoryId) {
      assertUuid(query.categoryId, 'Категория')
      params.push(query.categoryId)
      where.push(`l.category_id = $${params.length}`)
    }
    if (query.status) {
      if (!['new', 'rejected', 'replied', 'failed', 'dismissed'].includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where.push(`l.status = $${params.length}`)
    }
    const sql = where.length ? `where ${where.join(' and ')}` : ''
    const [rows, total] = await Promise.all([
      q<Row>(
        `select l.*, c.name as category_name, coalesce(s.title, s.screen_name) as source_title, a.name as replied_by_name
         from vk_leads l left join categories c on c.id = l.category_id left join vk_sources s on s.id = l.source_id
         left join vk_accounts a on a.id = l.replied_by ${sql} order by l.created_at desc limit ${pageSize} offset ${offset}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from vk_leads l ${sql}`, params),
    ])
    return {
      items: rows.map((r) => ({
        id: r.id as ID,
        categoryName: (r.category_name as string | null) ?? null,
        sourceTitle: (r.source_title as string | null) ?? null,
        authorId: r.author_id ? Number(r.author_id) : null,
        authorName: String(r.author_name ?? ''),
        text: String(r.text),
        url: String(r.url),
        isComment: r.comment_id !== null && r.comment_id !== undefined,
        status: r.status as VkLeadStatus,
        reason: (r.reason as string | null) ?? null,
        replyText: (r.reply_text as string | null) ?? null,
        repliedBy: (r.replied_by_name as string | null) ?? null,
        repliedAt: r.status === 'replied' ? ISO(r.replied_at) : null,
        postedAt: ISO(r.posted_at),
        createdAt: ISO(r.created_at)!,
      })),
      total: total?.n ?? 0,
      page,
      pageSize,
    }
  },

  async setVkLeadStatus(id, status) {
    assertUuid(id, 'Лид')
    if (status !== 'new' && status !== 'dismissed') throw new ServiceError('Неизвестный статус')
    await q(`update vk_leads set status = $2, replied_at = case when $2 = 'new' then null else replied_at end where id = $1`, [id, status])
  },

  async runVkNow() {
    return runVk({ deadline: Date.now() + 40_000, force: true })
  },
}
