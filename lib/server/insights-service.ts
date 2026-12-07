import 'server-only'
import { evaluateFilters } from '../filter-engine'
import { ruleTypeMeta } from '../labels'
import { loadPriceList } from '../runtime/ai-usage'
import { errorText } from '../runtime/events'
import { getSecret, setSecret } from '../runtime/secrets'
import { serviceChatClause } from '../runtime/service-chats'
import type { FilterRule, FilterRuleType, ID } from '../types'
import { ServiceError } from '../api/service'
import type {
  AccountIncident,
  AiCostReport,
  AudienceChat,
  ChatSearch,
  CategoryCost,
  FilterDraft,
  FilterPreviewSample,
  FoundChat,
  InsightsApi,
  SpamStatus,
} from '../api/insights'
import { q, q1 } from './db'
import { globalStopRules } from './lead-guard'
import { mapRule } from './mappers'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RULE_TYPES: FilterRuleType[] = ['include_any', 'include_all', 'exclude_any']
const FLOOD_RE = 'FLOOD|SLOWMODE|PEER_FLOOD|Слишком много запросов|просит подождать'
const BAN_RE = 'USER_DEACTIVATED|PHONE_NUMBER_BANNED|SESSION_REVOKED|AUTH_KEY_UNREGISTERED|USER_BANNED|CHANNEL_BANNED|заблокирован|забанен'

function assertUuid(id: unknown, what: string): asserts id is ID {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError(`${what} не найден`)
}

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)

async function enqueue(type: 'check_spambot' | 'search_chats', accountId: ID, payload: Record<string, string> = {}) {
  await q('insert into worker_commands (type, account_id, payload) values ($1, $2, $3::jsonb)', [type, accountId, JSON.stringify(payload)])
  await q(`select pg_notify('worker_commands', $1)`, [type])
}

// ───────────── Keyword dry run ─────────────

function applyDrafts(saved: FilterRule[], drafts: FilterDraft[], categoryId: ID): FilterRule[] {
  const byId = new Map(drafts.filter((d) => d.ruleId).map((d) => [d.ruleId!, d]))
  const rules = saved.flatMap((r) => {
    const d = byId.get(r.id)
    if (!d) return [r]
    // Matches the editor: saving an empty list deletes the rule.
    return d.values.length ? [{ ...r, values: d.values }] : []
  })
  for (const d of drafts) {
    if (d.ruleId || !d.values.length) continue
    rules.push({
      id: `draft-${d.type}`,
      name: ruleTypeMeta[d.type].label,
      categoryId,
      chatId: null,
      type: d.type,
      matchMode: 'substring',
      values: d.values,
      priority: 50,
      active: true,
      createdAt: new Date().toISOString(),
    })
  }
  return rules
}

function validDrafts(input: unknown): FilterDraft[] {
  if (!Array.isArray(input) || input.length > 30) throw new ServiceError('Некорректный черновик правил')
  return input.map((d) => {
    const ruleId = d?.ruleId ?? null
    if (ruleId !== null) assertUuid(ruleId, 'Список')
    if (!RULE_TYPES.includes(d?.type)) throw new ServiceError('Неизвестный тип списка')
    const values = Array.isArray(d?.values) ? d.values.map((v: unknown) => String(v).trim()).filter(Boolean).slice(0, 2000) : []
    return { ruleId, type: d.type, values }
  })
}

const countTop = (map: Map<string, number>, n: number) =>
  [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }))

type LolzMethods = 'getLolzStatus' | 'setLolzSettings' | 'searchLolz' | 'buyLolzAccount' | 'advanceLolzPurchase' | 'listLolzPurchases'

export const insightsService: Omit<InsightsApi, LolzMethods> = {
  async previewFilters(categoryId, drafts, limit) {
    assertUuid(categoryId, 'Категория')
    const draft = validDrafts(drafts)
    const n = clamp(limit, 50, 2000, 1000)
    const [ruleRows, messages] = await Promise.all([
      q('select * from filter_rules where category_id = $1', [categoryId]),
      q<{ id: ID; text: string; chat_id: ID | null; received_at: Date; title: string }>(
        `select m.id, m.text, m.chat_id, m.received_at, coalesce(c.title, '') as title
         from incoming_messages m left join telegram_chats c on c.id = m.chat_id
         where m.category_id = $1 order by m.received_at desc limit $2`,
        [categoryId, n],
      ),
    ])
    const usesGlobal = await q1<{ on: boolean }>('select use_global_stop_words as on from categories where id = $1', [categoryId])
    const globalRules = usesGlobal?.on === false ? [] : await globalStopRules(categoryId)
    const own = ruleRows.map(mapRule)
    const saved = [...globalRules, ...own]
    const next = [...globalRules, ...applyDrafts(own, draft, categoryId)]

    const sample = (m: (typeof messages)[number], matched: string[], reason: string | null): FilterPreviewSample => ({
      messageId: m.id,
      text: m.text.slice(0, 400),
      chatTitle: m.title,
      at: new Date(m.received_at).toISOString(),
      matched,
      reason,
    })

    let savedPassed = 0
    let draftPassed = 0
    const gained: FilterPreviewSample[] = []
    const lost: FilterPreviewSample[] = []
    const passed: FilterPreviewSample[] = []
    let gainedCount = 0
    let lostCount = 0
    const keywordHits = new Map<string, number>()
    const stopWordHits = new Map<string, number>()
    const reasons = new Map<string, number>()

    for (const m of messages) {
      const before = evaluateFilters(m.text, saved, { categoryId, chatId: m.chat_id })
      const after = evaluateFilters(m.text, next, { categoryId, chatId: m.chat_id })
      if (before.passed) savedPassed++
      const included = after.matches.filter((x) => x.type !== 'exclude_any').map((x) => x.value)
      for (const x of after.matches) {
        const target = x.type === 'exclude_any' ? stopWordHits : keywordHits
        target.set(x.value, (target.get(x.value) ?? 0) + 1)
      }
      if (after.passed) {
        draftPassed++
        if (passed.length < 40) passed.push(sample(m, included, null))
        if (!before.passed) {
          gainedCount++
          if (gained.length < 25) gained.push(sample(m, included, null))
        }
      } else {
        // Group by the reason kind; the concrete stop-words are already listed separately.
        const full = after.reason ?? 'Не прошло'
        const reason = full.split(/[«(]/)[0].trim().replace(/[:,\s]+$/, '') || full
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
        if (before.passed) {
          lostCount++
          if (lost.length < 25) lost.push(sample(m, included, after.reason))
        }
      }
    }

    return {
      scanned: messages.length,
      oldestAt: iso(messages.at(-1)?.received_at),
      savedPassed,
      draftPassed,
      gained,
      gainedCount,
      lost,
      lostCount,
      passed,
      keywordHits: countTop(keywordHits, 15),
      stopWordHits: countTop(stopWordHits, 10),
      reasons: countTop(reasons, 6).map(({ value, count }) => ({ reason: value, count })),
    }
  },

  // ───────────── Audience quality ─────────────

  async getAudienceReport(categoryId, days) {
    assertUuid(categoryId, 'Категория')
    const d = clamp(days, 1, 30, 7)
    const cat = await q1<{ id: ID }>('select id from categories where id = $1', [categoryId])
    if (!cat) throw new ServiceError('Категория не найдена')
    const rows = await q<{
      telegram_id: string
      title: string
      username: string | null
      received: number
      passed: number
      apps: number
      last_at: Date | null
      excluded: boolean
    }>(
      `with pool as (
         select distinct on (c.telegram_id) c.telegram_id, c.title, c.username
         from telegram_chats c
         where c.status in ('active', 'pending')
           and not ${serviceChatClause('c')}
         order by c.telegram_id, c.updated_at desc
       ),
       listed as (select telegram_id, title, username from pool),
       stats as (
         select c.telegram_id,
           count(*)::int as received,
           count(*) filter (where r.filter_passed)::int as passed,
           count(a.id)::int as apps,
           max(m.received_at) as last_at
         from incoming_messages m
         join telegram_chats c on c.id = m.chat_id
         left join processing_results r on r.message_id = m.id
         left join applications a on a.message_id = m.id
         where m.category_id = $1 and m.received_at >= now() - make_interval(days => $2)
         group by c.telegram_id
       )
       select l.telegram_id, l.title, l.username,
         coalesce(s.received, 0) as received, coalesce(s.passed, 0) as passed, coalesce(s.apps, 0) as apps, s.last_at,
         false as excluded
       from listed l left join stats s on s.telegram_id = l.telegram_id
       order by coalesce(s.apps, 0) desc, coalesce(s.passed, 0) desc, coalesce(s.received, 0) desc, l.title`,
      [categoryId, d],
    )
    const chats: AudienceChat[] = rows.map((r) => ({
      telegramId: r.telegram_id,
      title: r.title,
      username: r.username,
      received: r.received,
      passedFilter: r.passed,
      applications: r.apps,
      lastMessageAt: iso(r.last_at),
      excluded: r.excluded,
    }))
    const active = chats.filter((c) => !c.excluded)
    return {
      days: d,
      chats,
      totals: {
        chats: active.length,
        silent: active.filter((c) => c.received === 0).length,
        noKeywordHits: active.filter((c) => c.received > 0 && c.passedFilter === 0).length,
        excluded: chats.length - active.length,
        received: active.reduce((s, c) => s + c.received, 0),
        passedFilter: active.reduce((s, c) => s + c.passedFilter, 0),
        applications: active.reduce((s, c) => s + c.applications, 0),
      },
    }
  },

  async setChatExcluded(categoryId, telegramIds, excluded) {
    assertUuid(categoryId, 'Категория')
    if (!Array.isArray(telegramIds) || telegramIds.length === 0 || telegramIds.length > 5000) throw new ServiceError('Не выбраны чаты')
    const ids = [...new Set(telegramIds.map(String).filter((t) => /^-?\d{1,20}$/.test(t)))]
    if (!ids.length) throw new ServiceError('Не выбраны чаты')
    if (excluded) throw new ServiceError('Каждая категория слушает все чаты — отсекайте лишнее стоп-словами')
    const r = await q<{ telegram_id: string }>(
      'delete from category_chat_exclusions where category_id = $1 and telegram_id = any($2::text[]) returning telegram_id',
      [categoryId, ids],
    )
    return { changed: r.length }
  },

  // ───────────── AI costs ─────────────

  async getAiCostReport(days) {
    const d = clamp(days, 1, 90, 30)
    const [list, usage, apps, names] = await Promise.all([
      loadPriceList(),
      q<{ category_id: ID | null; model: string; calls: number; real: number; input: string; output: string }>(
        `select category_id, model, count(*)::int as calls, count(*) filter (where not cached)::int as real,
           coalesce(sum(input_tokens) filter (where not cached), 0)::text as input,
           coalesce(sum(output_tokens) filter (where not cached), 0)::text as output
         from ai_calls where at >= now() - make_interval(days => $1) group by 1, 2`,
        [d],
      ),
      q<{ category_id: ID | null; n: number }>(
        `select category_id, count(*)::int as n from applications where created_at >= now() - make_interval(days => $1) group by 1`,
        [d],
      ),
      q<{ id: ID; name: string }>('select id, name from categories'),
    ])
    const nameOf = new Map(names.map((r) => [r.id, r.name]))
    const appsOf = new Map(apps.map((r) => [r.category_id ?? 'none', r.n]))
    const byCat = new Map<string, CategoryCost>()
    const priceFor = (model: string) => list?.prices.get(model) ?? list?.prices.get(model.replace(/^[^/]+\//, ''))

    for (const r of usage) {
      const key = r.category_id ?? 'none'
      const row = byCat.get(key) ?? {
        categoryId: r.category_id,
        name: r.category_id ? (nameOf.get(r.category_id) ?? 'Удалённая категория') : 'Без категории (нейрокомментинг, тесты)',
        calls: 0,
        tokens: 0,
        spend: list ? 0 : null,
        applications: appsOf.get(key) ?? 0,
        perApplication: null,
      }
      row.calls += r.calls
      row.tokens += Number(r.input) + Number(r.output)
      const price = priceFor(r.model)
      if (row.spend !== null && price) row.spend += Number(r.input) * price.input + Number(r.output) * price.output
      byCat.set(key, row)
    }
    for (const [key, n] of appsOf) {
      if (byCat.has(key) || key === 'none') continue
      byCat.set(key, { categoryId: key, name: nameOf.get(key) ?? 'Удалённая категория', calls: 0, tokens: 0, spend: list ? 0 : null, applications: n, perApplication: null })
    }
    const categories = [...byCat.values()]
      .map((c) => ({ ...c, perApplication: c.spend !== null && c.applications > 0 ? c.spend / c.applications : null }))
      .sort((a, b) => (b.spend ?? b.tokens) - (a.spend ?? a.tokens))
    const spend = list ? categories.reduce((s, c) => s + (c.spend ?? 0), 0) : null
    const applications = categories.reduce((s, c) => s + c.applications, 0)
    return {
      days: d,
      currency: list?.currency ?? null,
      priced: Boolean(list),
      categories,
      total: {
        calls: categories.reduce((s, c) => s + c.calls, 0),
        tokens: categories.reduce((s, c) => s + c.tokens, 0),
        spend,
        applications,
        perApplication: spend !== null && applications > 0 ? spend / applications : null,
      },
    } satisfies AiCostReport
  },

  // ───────────── Account health ─────────────

  async getAccountHealth() {
    const rows = await q<{
      id: ID
      name: string
      status: string
      last_error: string | null
      spam_status: SpamStatus | null
      spam_at: Date | null
      spam_until: Date | null
      spam_reply: string | null
      queued: boolean
      floods: number
      errors: number
      losses: number
      last_incident: Date | null
    }>(
      `select a.id, a.display_name as name, a.status, a.last_error,
         s.status as spam_status, s.checked_at as spam_at, s.limited_until as spam_until, s.reply as spam_reply,
         exists (select 1 from worker_commands w where w.account_id = a.id and w.type = 'check_spambot' and w.status in ('pending', 'running')) as queued,
         coalesce(e.floods, 0) as floods, coalesce(e.errors, 0) as errors, coalesce(l.n, 0) as losses,
         greatest(e.last_at, l.last_at) as last_incident
       from telegram_accounts a
       left join lateral (
         select status, checked_at, limited_until, reply from account_spam_checks where account_id = a.id order by checked_at desc limit 1
       ) s on true
       left join lateral (
         select count(*) filter (where summary ~* $1)::int as floods,
                count(*) filter (where level = 'error')::int as errors,
                max(at) as last_at
         from system_events where account_id = a.id and level in ('warning', 'error') and at >= now() - interval '7 days'
       ) e on true
       left join lateral (
         select count(*)::int as n, max(lost_at) as last_at from chat_losses where account_id = a.id and lost_at >= now() - interval '7 days'
       ) l on true
       order by a.created_at`,
      [FLOOD_RE],
    )
    return {
      accounts: rows.map((r) => ({
        accountId: r.id,
        name: r.name,
        status: r.status,
        lastError: r.last_error,
        spam: r.spam_status
          ? { status: r.spam_status, checkedAt: iso(r.spam_at)!, limitedUntil: iso(r.spam_until), reply: r.spam_reply ?? '' }
          : null,
        spamCheckQueued: r.queued,
        floods7d: r.floods,
        errors7d: r.errors,
        chatLosses7d: r.losses,
        lastIncidentAt: iso(r.last_incident),
      })),
    }
  },

  async listAccountIncidents(accountId) {
    assertUuid(accountId, 'Аккаунт')
    const rows = await q<{ at: Date; kind: AccountIncident['kind']; summary: string }>(
      `(select at, case when summary ~* $2 then 'flood' when summary ~* $3 then 'ban' else 'error' end as kind, summary
        from system_events where account_id = $1 and level in ('warning', 'error') and at >= now() - interval '30 days'
          and summary not like '@SpamBot:%'
        order by at desc limit 150)
       union all
       (select lost_at, 'kick', 'Исключён из «' || coalesce(nullif(title, ''), 'чата') || '»'
        from chat_losses where account_id = $1 and lost_at >= now() - interval '30 days' order by lost_at desc limit 100)
       union all
       (select checked_at, 'spam', case status when 'clean' then '@SpamBot: ограничений нет' when 'limited' then '@SpamBot: спам-блок' else '@SpamBot: ответ не распознан' end
        from account_spam_checks where account_id = $1 and checked_at >= now() - interval '30 days' order by checked_at desc limit 30)
       order by 1 desc limit 200`,
      [accountId, FLOOD_RE, BAN_RE],
    )
    return rows.map((r) => ({ at: new Date(r.at).toISOString(), kind: r.kind, summary: r.summary }))
  },

  async checkSpamBot(accountIds) {
    if (!Array.isArray(accountIds) || !accountIds.length || accountIds.length > 200) throw new ServiceError('Не выбраны аккаунты')
    accountIds.forEach((id) => assertUuid(id, 'Аккаунт'))
    const ready = await q<{ id: ID }>(
      `select id from telegram_accounts a where id = any($1::uuid[]) and session_encrypted is not null and status = 'active'
         and not exists (select 1 from worker_commands w where w.account_id = a.id and w.type = 'check_spambot' and w.status in ('pending', 'running'))`,
      [accountIds],
    )
    for (const r of ready) await enqueue('check_spambot', r.id)
    if (!ready.length) throw new ServiceError('Нет авторизованных активных аккаунтов для проверки (или проверка уже в очереди)')
    return { queued: ready.length }
  },

  // ───────────── Chat discovery ─────────────

  async getDiscoveryStatus() {
    const [tgstat, accounts, recent] = await Promise.all([
      getSecret('tgstat_token'),
      q<{ id: ID; name: string }>(
        `select id, display_name as name from telegram_accounts where session_encrypted is not null and status = 'active' order by last_activity_at desc nulls last`,
      ),
      q('select * from chat_searches order by created_at desc limit 8'),
    ])
    return {
      tgstatConfigured: Boolean(tgstat),
      searchAccounts: accounts,
      recent: await Promise.all(recent.map(mapSearch)),
    }
  },

  async startChatSearch(input) {
    const query = String(input?.query ?? '').trim().replace(/\s+/g, ' ')
    if (query.length < 2 || query.length > 200) throw new ServiceError('Запрос — от 2 до 200 символов', 'query')
    const source = input?.source === 'tgstat' ? 'tgstat' : 'telegram'

    if (source === 'tgstat') {
      const token = await getSecret('tgstat_token')
      if (!token) throw new ServiceError('Добавьте токен TGStat API', 'token')
      const row = (await q1<{ id: ID }>(`insert into chat_searches (query, source) values ($1, 'tgstat') returning id`, [query]))!
      try {
        const results = await tgstatSearch(token.value, query)
        await q(`update chat_searches set status = 'done', results = $2::jsonb, finished_at = now() where id = $1`, [row.id, JSON.stringify(results)])
      } catch (err) {
        await q(`update chat_searches set status = 'failed', error = $2, finished_at = now() where id = $1`, [row.id, errorText(err)])
      }
      return insightsService.getChatSearch(row.id)
    }

    let accountId = input?.accountId ?? null
    if (accountId) assertUuid(accountId, 'Аккаунт')
    const account = await q1<{ id: ID }>(
      `select id from telegram_accounts where session_encrypted is not null and status = 'active' ${accountId ? 'and id = $1' : ''}
       order by last_activity_at desc nulls last limit 1`,
      accountId ? [accountId] : [],
    )
    if (!account) throw new ServiceError('Нет активного авторизованного аккаунта для поиска', 'accountId')
    accountId = account.id
    const row = (await q1<{ id: ID }>(`insert into chat_searches (query, source, account_id) values ($1, 'telegram', $2) returning id`, [query, accountId]))!
    await enqueue('search_chats', accountId, { searchId: row.id })
    return insightsService.getChatSearch(row.id)
  },

  async getChatSearch(id) {
    assertUuid(id, 'Поиск')
    const row = await q1('select * from chat_searches where id = $1', [id])
    if (!row) throw new ServiceError('Поиск не найден')
    // A worker crash leaves the row pending forever; after two minutes it is reported as failed.
    if (row.status === 'pending' && Date.now() - new Date(row.created_at).getTime() > 120_000) {
      const failed = await q1(
        `update chat_searches s set status = 'failed', error = coalesce(
           (select w.error from worker_commands w where w.type = 'search_chats' and w.payload->>'searchId' = s.id::text and w.status = 'failed' limit 1),
           'Поиск не выполнился за 2 минуты — проверьте, что аккаунт онлайн'), finished_at = now()
         where id = $1 and status = 'pending' returning *`,
        [id],
      )
      if (failed) return mapSearch(failed)
    }
    return mapSearch(row)
  },

  async setDiscoveryToken(token) {
    const v = token === null ? '' : String(token).trim()
    if (v && !/^[\w-]{16,128}$/.test(v)) throw new ServiceError('Токен TGStat — строка из букв и цифр', 'token')
    if (v) await tgstatCheckToken(v)
    await setSecret('tgstat_token', v || null)
  },
}

async function mapSearch(r: Record<string, unknown>): Promise<ChatSearch> {
  const results = (Array.isArray(r.results) ? r.results : []) as FoundChat[]
  const usernames = results.map((x) => x.username?.toLowerCase()).filter((x): x is string => Boolean(x))
  const known = usernames.length
    ? new Set((await q<{ u: string }>('select lower(username) as u from catalog_chats where lower(username) = any($1::text[])', [usernames])).map((x) => x.u))
    : new Set<string>()
  return {
    id: r.id as ID,
    query: r.query as string,
    source: r.source as ChatSearch['source'],
    status: r.status as ChatSearch['status'],
    error: (r.error as string | null) ?? null,
    results: results
      .map((x) => ({ ...x, inCatalog: Boolean(x.username && known.has(x.username.toLowerCase())) }))
      .sort((a, b) => Number(a.kind !== 'group') - Number(b.kind !== 'group') || (b.members ?? 0) - (a.members ?? 0)),
    createdAt: new Date(r.created_at as string).toISOString(),
  }
}

function tgstatErrorText(code: string) {
  if (code === 'no_active_subscription')
    return 'TGStat: на этом токене нет тарифа с поиском каналов. Бесплатный Stat API (FREE) поиск не включает — подключите тариф с методом channels/search или ищите через Telegram.'
  if (/token/i.test(code)) return `TGStat отклонил токен: ${code}`
  return `TGStat: ${code}`
}

/** usage/stat answers on every tariff and does not spend request quota, so it validates the token itself. */
async function tgstatCheckToken(token: string) {
  const url = new URL('https://api.tgstat.ru/usage/stat')
  url.searchParams.set('token', token)
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), cache: 'no-store' })
  const json = (await res.json().catch(() => null)) as { status?: string; error?: string } | null
  if (!res.ok || json?.status !== 'ok') throw new ServiceError(tgstatErrorText(json?.error ?? `HTTP ${res.status}`), 'token')
}

/** TGStat API: https://api.tgstat.ru/docs/ru/channels/search.html — peer_type=chat finds public groups. */
async function tgstatSearch(token: string, query: string, limit = 100): Promise<FoundChat[]> {
  const url = new URL('https://api.tgstat.ru/channels/search')
  url.searchParams.set('token', token)
  url.searchParams.set('q', query)
  url.searchParams.set('peer_type', 'chat')
  url.searchParams.set('limit', String(limit))
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000), cache: 'no-store' })
  const json = (await res.json().catch(() => null)) as { status?: string; error?: string; response?: { items?: Record<string, unknown>[] } } | null
  if (!res.ok || json?.status !== 'ok') throw new ServiceError(tgstatErrorText(json?.error ?? `HTTP ${res.status}`))
  return (json.response?.items ?? []).map((it) => {
    const username = typeof it.username === 'string' ? it.username.replace(/^@/, '') : null
    const link = typeof it.link === 'string' ? (it.link.startsWith('http') ? it.link : `https://${it.link}`) : username ? `https://t.me/${username}` : null
    return {
      title: String(it.title ?? username ?? 'Без названия'),
      username,
      link,
      members: typeof it.participants_count === 'number' ? it.participants_count : null,
      kind: it.peer_type === 'channel' ? 'channel' : 'group',
      about: String(it.about ?? '').slice(0, 300),
      inCatalog: false,
    } satisfies FoundChat
  })
}
