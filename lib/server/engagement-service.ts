import 'server-only'
import { ServiceError } from '../api/service'
import type { ChatTaxonomy, DialogItem, EngagementApi, ProvocationItem, ProvocationScenario, ProvocationScenarioInput } from '../api/engagement'
import { tagCatalogChats } from '../runtime/chat-tagging'
import { errorText } from '../runtime/events'
import { writeProvocation } from '../runtime/provocations'
import type { ConversationMode, ID } from '../types'
import { q, q1, tx } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MODEL_RE = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i
const ISO = (v: unknown) => (v ? new Date(v as string).toISOString() : null)

function assertUuid(v: unknown, what: string): asserts v is ID {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw new ServiceError(`${what}: некорректный идентификатор`)
}

const intIn = (v: unknown, min: number, max: number, field: string, what: string) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw new ServiceError(`${what}: от ${min} до ${max}`, field)
  return n
}

// ───────────── Scenarios ─────────────

const SCENARIO_SELECT = `
  select s.*, c.name as category_name,
    (select count(*) filter (where p.status = 'scheduled')::int from provocations p where p.scenario_id = s.id) as n_scheduled,
    (select count(*) filter (where p.status = 'asked')::int from provocations p where p.scenario_id = s.id) as n_asked,
    (select count(*) filter (where p.status = 'done')::int from provocations p where p.scenario_id = s.id) as n_done,
    (select count(*) filter (where p.status = 'failed')::int from provocations p where p.scenario_id = s.id) as n_failed
  from provocation_scenarios s left join categories c on c.id = s.category_id`

function mapScenario(r: Record<string, unknown>): ProvocationScenario {
  return {
    id: r.id as ID,
    name: String(r.name),
    categoryId: (r.category_id as ID | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    brief: String(r.brief ?? ''),
    askerAccountIds: (r.asker_account_ids as ID[]) ?? [],
    answererAccountIds: (r.answerer_account_ids as ID[]) ?? [],
    answerDelayMin: Number(r.answer_delay_min),
    answerDelayMax: Number(r.answer_delay_max),
    chatCooldownDays: Number(r.chat_cooldown_days),
    dailyLimit: Number(r.daily_limit),
    model: String(r.model ?? ''),
    enabled: !!r.enabled,
    stats: { scheduled: Number(r.n_scheduled ?? 0), asked: Number(r.n_asked ?? 0), done: Number(r.n_done ?? 0), failed: Number(r.n_failed ?? 0) },
    createdAt: ISO(r.created_at)!,
    updatedAt: ISO(r.updated_at)!,
  }
}

async function validScenario(input: ProvocationScenarioInput) {
  const name = String(input.name ?? '').trim().slice(0, 120)
  if (!name) throw new ServiceError('Назовите сценарий', 'name')
  const brief = String(input.brief ?? '').trim().slice(0, 4000)
  if (brief.length < 20) throw new ServiceError('Опишите ситуацию и что должен порекомендовать отвечающий — хотя бы пару предложений', 'brief')
  let categoryId: ID | null = null
  if (input.categoryId) {
    assertUuid(input.categoryId, 'Категория')
    if (!(await q1('select 1 from categories where id = $1', [input.categoryId]))) throw new ServiceError('Категория не найдена', 'categoryId')
    categoryId = input.categoryId
  }
  const ids = async (v: unknown, field: string, what: string) => {
    if (!Array.isArray(v) || !v.length) throw new ServiceError(`Выберите ${what}`, field)
    const list = [...new Set(v.map(String))].slice(0, 100)
    for (const id of list) assertUuid(id, 'Аккаунт')
    const found = await q1<{ n: number }>('select count(*)::int as n from telegram_accounts where id = any($1::uuid[])', [list])
    if (found!.n !== list.length) throw new ServiceError('Часть аккаунтов удалена — обновите страницу', field)
    return list
  }
  const askers = await ids(input.askerAccountIds, 'askerAccountIds', 'хотя бы одного провокатора')
  const answerers = await ids(input.answererAccountIds, 'answererAccountIds', 'хотя бы одного отвечающего')
  if (askers.length === 1 && answerers.length === 1 && askers[0] === answerers[0]) {
    throw new ServiceError('Провокатор и отвечающий должны быть разными аккаунтами', 'answererAccountIds')
  }
  const min = intIn(input.answerDelayMin, 1, 1440, 'answerDelayMin', 'Задержка ответа, мин')
  const max = intIn(input.answerDelayMax, 1, 1440, 'answerDelayMax', 'Задержка ответа, мин')
  if (max < min) throw new ServiceError('Максимальная задержка не меньше минимальной', 'answerDelayMax')
  const model = String(input.model ?? '').trim()
  if (model && !MODEL_RE.test(model)) throw new ServiceError('Укажите идентификатор модели, например openai/gpt-5.4-nano', 'model')
  return {
    name,
    brief,
    categoryId,
    askers,
    answerers,
    min,
    max,
    cooldown: intIn(input.chatCooldownDays, 0, 365, 'chatCooldownDays', 'Пауза между вопросами в одном чате, дней'),
    daily: intIn(input.dailyLimit, 0, 1000, 'dailyLimit', 'Лимит вопросов в сутки'),
    model,
    enabled: !!input.enabled,
  }
}

function mapProvocation(r: Record<string, unknown>): ProvocationItem {
  return {
    id: r.id as ID,
    scenarioId: r.scenario_id as ID,
    scenarioName: String(r.scenario_name ?? ''),
    chatLink: String(r.chat_link),
    chatTitle: String(r.chat_title ?? ''),
    status: r.status as ProvocationItem['status'],
    scheduledAt: ISO(r.scheduled_at)!,
    askerName: (r.asker_name as string | null) ?? null,
    answererName: (r.answerer_name as string | null) ?? null,
    question: (r.question as string | null) ?? null,
    answer: (r.answer as string | null) ?? null,
    askedAt: ISO(r.asked_at),
    answerDueAt: ISO(r.answer_due_at),
    answeredAt: ISO(r.answered_at),
    error: (r.error as string | null) ?? null,
  }
}

// ───────────── Taxonomy ─────────────

async function taxonomyView(): Promise<ChatTaxonomy> {
  const [tags, regions, totals] = await Promise.all([
    q<{ id: ID; name: string; chats: number }>(
      `select t.id, t.name, (select count(*)::int from catalog_chat_tags ct where ct.tag_id = t.id) as chats from chat_tags t order by t.name`,
    ),
    q<{ id: ID; name: string; chats: number }>(
      `select r.id, r.name, (select count(*)::int from catalog_chats cc where cc.region_id = r.id) as chats from chat_regions r order by r.name`,
    ),
    q1<{ total: number; tagged: number }>(`select count(*)::int as total, count(*) filter (where tagged_at is not null)::int as tagged from catalog_chats`),
  ])
  return { tags, regions, totalChats: totals?.total ?? 0, taggedChats: totals?.tagged ?? 0 }
}

const cleanNames = (list: unknown, what: string) => {
  if (!Array.isArray(list)) throw new ServiceError(`Некорректный список: ${what}`)
  const seen = new Map<string, string>()
  for (const v of list) {
    const name = String(v).trim().replace(/\s+/g, ' ').slice(0, 60)
    if (name) seen.set(name.toLowerCase(), name)
  }
  if (seen.size > 500) throw new ServiceError(`Не больше 500 значений: ${what}`)
  return [...seen.values()]
}

export const engagementService: EngagementApi = {
  async getCategoryDialogs(categoryId) {
    assertUuid(categoryId, 'Категория')
    const rows = await q<Record<string, unknown>>(
      `select cv.id, cv.application_id, cv.mode, cv.intent, cv.ai_turns, cv.mode_reason, cv.created_at,
              m.author_name, m.author_username, acc.display_name as account_name,
              last.text as last_text, last.direction as last_direction, last.created_at as last_at
       from conversations cv
       join applications ap on ap.id = cv.application_id
       join incoming_messages m on m.id = ap.message_id
       join telegram_accounts acc on acc.id = cv.account_id
       left join lateral (select text, direction, created_at from conversation_messages cm where cm.conversation_id = cv.id order by created_at desc limit 1) last on true
       where ap.category_id = $1 and cv.kind = 'private'
       order by (cv.mode = 'handoff' or cv.intent = 'buying') desc, coalesce(last.created_at, cv.created_at) desc
       limit 100`,
      [categoryId],
    )
    const counts = await q<{ mode: ConversationMode; n: number }>(
      `select cv.mode, count(*)::int as n from conversations cv join applications ap on ap.id = cv.application_id
       where ap.category_id = $1 and cv.kind = 'private' group by cv.mode`,
      [categoryId],
    )
    const warm = await q1<{ n: number }>(
      `select count(*)::int as n from conversations cv join applications ap on ap.id = cv.application_id
       where ap.category_id = $1 and (cv.mode = 'handoff' or cv.intent = 'buying')`,
      [categoryId],
    )
    const items: DialogItem[] = rows.map((r) => ({
      id: r.id as ID,
      applicationId: r.application_id as ID,
      authorName: String(r.author_name ?? ''),
      authorUsername: (r.author_username as string | null) ?? null,
      accountName: String(r.account_name ?? ''),
      mode: r.mode as ConversationMode,
      intent: r.intent as DialogItem['intent'],
      aiTurns: Number(r.ai_turns ?? 0),
      modeReason: (r.mode_reason as string | null) ?? null,
      lastText: (r.last_text as string | null) ?? null,
      lastDirection: (r.last_direction as 'in' | 'out' | null) ?? null,
      lastAt: ISO(r.last_at),
      createdAt: ISO(r.created_at)!,
    }))
    const byMode = { auto: 0, handoff: 0, stopped: 0, done: 0 } as Record<ConversationMode, number>
    for (const c of counts) byMode[c.mode] = c.n
    return { counts: byMode, warm: warm?.n ?? 0, items }
  },

  async getChatActivity(categoryId) {
    assertUuid(categoryId, 'Категория')
    const [totals, perSpammer, chats, rows] = await Promise.all([
      q1<{ sent: number; skipped: number; failed: number }>(
        `select count(*) filter (where status = 'sent')::int as sent, count(*) filter (where status = 'skipped')::int as skipped,
                count(*) filter (where status = 'failed')::int as failed
         from chat_activity_posts where category_id = $1 and created_at > now() - interval '24 hours'`,
        [categoryId],
      ),
      q<{ account_id: ID; display_name: string; sent: number; chats: number }>(
        `select ca.account_id, a.display_name,
           (select count(*)::int from chat_activity_posts p where p.account_id = ca.account_id and p.category_id = $1 and p.status = 'sent' and p.created_at > now() - interval '24 hours') as sent,
           (select count(distinct s.telegram_id)::int from telegram_chats s where s.account_id = ca.account_id and s.status in ('active','stopped') and s.type = 'supergroup'
              and s.telegram_id in (select telegram_id from telegram_chats c where c.category_id = $1 and c.status <> 'unavailable')) as chats
         from category_accounts ca join telegram_accounts a on a.id = ca.account_id
         where ca.category_id = $1 and ca.role = 'spammer' order by a.display_name`,
        [categoryId],
      ),
      q<{ telegram_id: string; title: string; username: string | null; spammers: number; sent: number }>(
        `with src as (
           select distinct on (telegram_id) telegram_id, coalesce(title, '') as title, username
           from telegram_chats where category_id = $1 and status <> 'unavailable' and type = 'supergroup' and telegram_id like '-100%'
           order by telegram_id, updated_at desc)
         select src.*,
           (select count(distinct s.account_id)::int from telegram_chats s join category_accounts ca on ca.account_id = s.account_id and ca.category_id = $1 and ca.role = 'spammer'
              where s.telegram_id = src.telegram_id and s.status in ('active','stopped')) as spammers,
           (select count(*)::int from chat_activity_posts p where p.chat_telegram_id = src.telegram_id and p.status = 'sent' and p.created_at > now() - interval '24 hours') as sent
         from src order by spammers desc, title`,
        [categoryId],
      ),
      q<Record<string, unknown>>(
        `select p.*, coalesce(a.display_name, 'Аккаунт') as account_name from chat_activity_posts p left join telegram_accounts a on a.id = p.account_id
         where p.category_id = $1 order by p.created_at desc limit 100`,
        [categoryId],
      ),
    ])
    return {
      sent24h: totals?.sent ?? 0,
      skipped24h: totals?.skipped ?? 0,
      failed24h: totals?.failed ?? 0,
      perSpammer: perSpammer.map((r) => ({ accountId: r.account_id, name: r.display_name, sent24h: r.sent, chats: r.chats })),
      chats: chats.map((r) => ({ telegramId: r.telegram_id, title: r.title, username: r.username, spammers: r.spammers, sent24h: r.sent })),
      items: rows.map((r) => ({
        id: r.id as ID,
        accountName: String(r.account_name),
        chatTitle: String(r.chat_title ?? ''),
        status: r.status as 'sent' | 'skipped' | 'failed',
        replyToAuthor: (r.reply_to_author as string | null) ?? null,
        replyToText: (r.reply_to_text as string | null) ?? null,
        text: (r.text as string | null) ?? null,
        note: (r.note as string | null) ?? null,
        testMode: !!r.test_mode,
        createdAt: ISO(r.created_at)!,
      })),
    }
  },

  async setConversationMode(id, mode) {
    assertUuid(id, 'Переписка')
    if (mode !== 'auto' && mode !== 'handoff' && mode !== 'stopped') throw new ServiceError('Недопустимый режим переписки')
    const reason = { auto: 'AI снова ведёт переписку', handoff: 'Оператор забрал переписку', stopped: 'Оператор остановил переписку' }[mode]
    const row = await q1<{ id: ID }>(
      `update conversations set mode = $2, mode_reason = $3, mode_changed_at = now(),
         active_until = case when $2 = 'auto' then greatest(active_until, now() + interval '7 days') else active_until end
       where id = $1 returning id`,
      [id, mode, reason],
    )
    if (!row) throw new ServiceError('Переписка не найдена — обновите страницу')
    if (mode !== 'auto') {
      await q(
        `update outgoing_messages o set status = 'failed', error = $2 from conversation_messages cm
         where cm.id = o.conversation_message_id and cm.conversation_id = $1 and o.kind = 'dialog_reply' and o.status = 'pending'`,
        [id, reason],
      )
    }
  },

  async listProvocationScenarios() {
    return (await q(`${SCENARIO_SELECT} order by s.created_at desc`)).map(mapScenario)
  },

  async saveProvocationScenario(id, input) {
    const v = await validScenario(input)
    const params = [v.name, v.categoryId, v.brief, v.askers, v.answerers, v.min, v.max, v.cooldown, v.daily, v.model, v.enabled]
    let rowId: ID
    if (id) {
      assertUuid(id, 'Сценарий')
      const row = await q1<{ id: ID }>(
        `update provocation_scenarios set name = $2, category_id = $3, brief = $4, asker_account_ids = $5, answerer_account_ids = $6,
           answer_delay_min = $7, answer_delay_max = $8, chat_cooldown_days = $9, daily_limit = $10, model = $11, enabled = $12, updated_at = now()
         where id = $1 returning id`,
        [id, ...params],
      )
      if (!row) throw new ServiceError('Сценарий не найден — обновите страницу')
      rowId = row.id
    } else {
      const row = await q1<{ id: ID }>(
        `insert into provocation_scenarios (name, category_id, brief, asker_account_ids, answerer_account_ids, answer_delay_min, answer_delay_max,
           chat_cooldown_days, daily_limit, model, enabled) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
        params,
      )
      rowId = row!.id
    }
    return mapScenario((await q1(`${SCENARIO_SELECT} where s.id = $1`, [rowId]))!)
  },

  async deleteProvocationScenario(id) {
    assertUuid(id, 'Сценарий')
    await q('delete from provocation_scenarios where id = $1', [id])
  },

  async planProvocations(scenarioId, input) {
    assertUuid(scenarioId, 'Сценарий')
    const scenario = await q1<{ chat_cooldown_days: number }>('select chat_cooldown_days from provocation_scenarios where id = $1', [scenarioId])
    if (!scenario) throw new ServiceError('Сценарий не найден — обновите страницу')
    if (!Array.isArray(input.catalogChatIds) || !input.catalogChatIds.length) throw new ServiceError('Выберите чаты каталога')
    const ids = [...new Set(input.catalogChatIds.map(String))].slice(0, 2000)
    for (const id of ids) assertUuid(id, 'Чат')
    const spreadHours = intIn(input.spreadHours, 0, 24 * 30, 'spreadHours', 'Распределить на, ч')
    const chats = await q<{ id: ID; link: string; title: string | null; telegram_id: string | null; busy: string | null }>(
      `select cc.id, cc.link, cc.title, cc.telegram_id,
         (select case when p.status in ('scheduled', 'asked') then 'Уже есть задача в очереди' else 'Вопрос был недавно' end
          from provocations p where p.chat_link = cc.link
            and (p.status in ('scheduled', 'asked') or p.asked_at >= now() - make_interval(days => $2)) limit 1) as busy
       from catalog_chats cc where cc.id = any($1::uuid[]) order by random()`,
      [ids, scenario.chat_cooldown_days],
    )
    const skipped = chats.filter((c) => c.busy).map((c) => ({ title: c.title ?? c.link, reason: c.busy! }))
    const fresh = chats.filter((c) => !c.busy)
    const step = fresh.length > 1 ? (spreadHours * 3600) / fresh.length : 0
    await tx(async (client) => {
      for (const [i, c] of fresh.entries()) {
        // Even spacing with jitter: questions never land on round minutes in a recognisable rhythm.
        const offset = Math.round(i * step + Math.random() * Math.min(step, 1800) * 0.5)
        await q(
          `insert into provocations (scenario_id, catalog_chat_id, chat_link, chat_title, chat_telegram_id, scheduled_at)
           values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
          [scenarioId, c.id, c.link, c.title ?? '', c.telegram_id, offset],
          client,
        )
      }
    })
    return { created: fresh.length, skipped: skipped.slice(0, 50) }
  },

  async listProvocations(query) {
    const page = Math.max(1, Math.floor(Number(query.page) || 1))
    const pageSize = Math.min(100, Math.max(10, Math.floor(Number(query.pageSize) || 25)))
    const params: unknown[] = []
    const where: string[] = []
    if (query.scenarioId) {
      assertUuid(query.scenarioId, 'Сценарий')
      params.push(query.scenarioId)
      where.push(`p.scenario_id = $${params.length}`)
    }
    if (query.status) {
      if (!['scheduled', 'asked', 'done', 'failed', 'cancelled'].includes(query.status)) throw new ServiceError('Неизвестный статус')
      params.push(query.status)
      where.push(`p.status = $${params.length}`)
    }
    const sql = where.length ? `where ${where.join(' and ')}` : ''
    const [rows, total] = await Promise.all([
      q(
        `select p.*, s.name as scenario_name, a.display_name as asker_name, b.display_name as answerer_name
         from provocations p join provocation_scenarios s on s.id = p.scenario_id
         left join telegram_accounts a on a.id = p.asker_account_id left join telegram_accounts b on b.id = p.answerer_account_id
         ${sql} order by coalesce(p.answered_at, p.asked_at, p.scheduled_at) desc limit ${pageSize} offset ${(page - 1) * pageSize}`,
        params,
      ),
      q1<{ n: number }>(`select count(*)::int as n from provocations p ${sql}`, params),
    ])
    return { items: rows.map(mapProvocation), total: total?.n ?? 0, page, pageSize }
  },

  async cancelProvocation(id) {
    assertUuid(id, 'Задача')
    const row = await q1(`update provocations set status = 'cancelled', error = 'Отменено оператором', locked_at = null where id = $1 and status in ('scheduled', 'asked') returning id`, [id])
    if (!row) throw new ServiceError('Задачу уже нельзя отменить — она выполнена или завершилась ошибкой')
  },

  async previewProvocation(scenarioId, input) {
    assertUuid(scenarioId, 'Сценарий')
    const s = await q1<{ brief: string; model: string; category_id: ID | null; category_name: string | null }>(
      `select s.brief, s.model, s.category_id, c.name as category_name from provocation_scenarios s left join categories c on c.id = s.category_id where s.id = $1`,
      [scenarioId],
    )
    if (!s) throw new ServiceError('Сценарий не найден — обновите страницу')
    try {
      return await writeProvocation(s, String(input.chatTitle ?? '').trim().slice(0, 200) || 'Чат жителей района')
    } catch (err) {
      throw new ServiceError(errorText(err))
    }
  },

  async getChatTaxonomy() {
    return taxonomyView()
  },

  async setChatTaxonomy(input) {
    const tags = cleanNames(input.tags, 'теги')
    const regions = cleanNames(input.regions, 'регионы')
    await tx(async (client) => {
      for (const [table, names] of [['chat_tags', tags], ['chat_regions', regions]] as const) {
        await q(`delete from ${table} where not (lower(name) = any($1::text[]))`, [names.map((n) => n.toLowerCase())], client)
        await q(`insert into ${table} (name) select unnest($1::text[]) on conflict (name) do nothing`, [names], client)
      }
    })
    return taxonomyView()
  },

  async tagCatalogChats(input) {
    const limit = intIn(input.limit, 1, 500, 'limit', 'Чатов за раз')
    try {
      // The RPC route allows 300 s; the AI batches stop early enough to answer before the platform cuts the request.
      return await tagCatalogChats({ onlyUntagged: !!input.onlyUntagged, limit, deadline: Date.now() + 240_000 })
    } catch (err) {
      throw new ServiceError(errorText(err))
    }
  },

  async setCatalogChatTags(catalogChatId, input) {
    assertUuid(catalogChatId, 'Чат')
    if (!Array.isArray(input.tagIds)) throw new ServiceError('Некорректный список тегов')
    const tagIds = [...new Set(input.tagIds.map(String))].slice(0, 20)
    for (const id of tagIds) assertUuid(id, 'Тег')
    if (input.regionId !== null) assertUuid(input.regionId, 'Регион')
    await tx(async (client) => {
      const chat = await q1('select 1 from catalog_chats where id = $1', [catalogChatId], client)
      if (!chat) throw new ServiceError('Чат каталога не найден — обновите страницу')
      await q('delete from catalog_chat_tags where catalog_chat_id = $1', [catalogChatId], client)
      if (tagIds.length) {
        await q(
          `insert into catalog_chat_tags (catalog_chat_id, tag_id, source) select $1, t.id, 'manual' from chat_tags t where t.id = any($2::uuid[])`,
          [catalogChatId, tagIds],
          client,
        )
      }
      await q('update catalog_chats set region_id = $2, tagged_at = now(), tag_error = null where id = $1', [catalogChatId, input.regionId], client)
    })
  },
}
