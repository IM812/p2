import 'server-only'
import {
  type CatalogChatView,
  type CatalogLinkMatch,
  type CatalogQuery,
  type CatalogState,
  type DataService,
  type ExtraChatView,
  type JoinQueueAccount,
  type JoinQueueItem,
  ServiceError,
} from '../api/service'
import { ACCOUNT_CHAT_LIMIT, MAX_CATALOG_LINKS, planDistribution } from '../catalog-plan'
import { normalizeChatActivity } from '../category-settings'
import { chatLinkKey, parseChatLink } from '../chat-link'
import { EXTRA_CHATS_WHERE, adoptAccountChats } from '../runtime/tg-catalog'
import { pickRelevantChats } from '../runtime/chat-sorter'
import type { AccountStatus, AppSettings, ID } from '../types'
import { q, q1, tx, type Queryable } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INSERT_CHUNK = 1000

// A seat is taken by a current membership or by a join that is still waiting in the queue.
const MEMBER_CHATS_SQL = `(select count(*) from telegram_chats tc where tc.account_id = ta.id and tc.status <> 'unavailable')::int`
const RESERVED_SEATS_SQL = `(select count(*) from catalog_assignments r where r.account_id = ta.id and r.state in ('pending','kicked'))::int`

async function freeSeats(accountIds: ID[], client?: Queryable) {
  const rows = await q<{ id: ID; members: number; reserved: number }>(
    `select ta.id, ${MEMBER_CHATS_SQL} as members, ${RESERVED_SEATS_SQL} as reserved from telegram_accounts ta where ta.id = any($1::uuid[])`,
    [accountIds],
    client,
  )
  const byId = new Map(rows.map((r) => [r.id, ACCOUNT_CHAT_LIMIT - r.members - r.reserved]))
  // Keep the admin's order so ties go to the account listed first.
  return accountIds.map((accountId) => ({ accountId, free: byId.get(accountId) ?? 0 }))
}

function assertIds(ids: unknown, what: string): asserts ids is ID[] {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) throw new ServiceError(`${what}: некорректный список`)
}

function normalizeLink(raw: string) {
  const target = parseChatLink(raw)
  const key = chatLinkKey(target)
  if (target.kind === 'invite') return { key, link: `https://t.me/+${target.value}`, username: null, invite: target.value }
  return { key, link: `https://t.me/${target.value}`, username: target.value, invite: null }
}

const ISO = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)

function catalogWhere(query: CatalogQuery) {
  const parts: string[] = []
  const params: unknown[] = []
  const add = (sql: string, value: unknown) => {
    params.push(value)
    parts.push(sql.replace('?', `$${params.length}`))
  }
  const search = query.search?.trim()
  if (search) add(`(cc.title ilike ? or cc.link ilike $${params.length + 1} or cc.username ilike $${params.length + 1} or cc.note ilike $${params.length + 1})`, `%${search}%`)
  if (query.categoryId && query.categoryId !== 'all') {
    if (query.categoryId === 'none') parts.push('not exists (select 1 from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id)')
    else add('exists (select 1 from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id and ccc.category_id = ?)', query.categoryId)
  }
  if (query.state && query.state !== 'all') add(`exists (select 1 from catalog_assignments x where x.catalog_chat_id = cc.id and x.state = ?)`, query.state)
  if (query.accountId === 'none') parts.push('not exists (select 1 from catalog_assignments x where x.catalog_chat_id = cc.id)')
  else if (query.accountId && query.accountId !== 'all') add(`exists (select 1 from catalog_assignments x where x.catalog_chat_id = cc.id and x.account_id = ?)`, query.accountId)
  if (query.tagId === 'none') parts.push('not exists (select 1 from catalog_chat_tags ct where ct.catalog_chat_id = cc.id)')
  else if (query.tagId && query.tagId !== 'all') add('exists (select 1 from catalog_chat_tags ct where ct.catalog_chat_id = cc.id and ct.tag_id = ?::uuid)', query.tagId)
  if (query.regionId === 'none') parts.push('cc.region_id is null')
  else if (query.regionId && query.regionId !== 'all') add('cc.region_id = ?::uuid', query.regionId)
  return { where: parts.length ? `where ${parts.join(' and ')}` : '', params }
}

async function loadViews(
  where: string,
  params: unknown[],
  client?: Queryable,
  page: { limit: number; offset: number } = { limit: 20000, offset: 0 },
): Promise<CatalogChatView[]> {
  const rows = await q<Record<string, unknown>>(
    `select cc.*, cat.name as category_name,
       coalesce((select json_agg(json_build_object(
          'accountId', a.account_id, 'accountName', ta.display_name,
          'accountCategory', (select wc.name from categories wc where wc.id = ta.work_category_id),
          'state', a.state, 'chatId', a.chat_id,
          'lastError', a.last_error, 'attempts', a.attempts, 'nextAttemptAt', a.next_attempt_at,
          'joinedAt', a.joined_at, 'leftAt', a.left_at, 'checkedAt', a.checked_at) order by ta.display_name)
        from catalog_assignments a join telegram_accounts ta on ta.id = a.account_id
        where a.catalog_chat_id = cc.id), '[]'::json) as assignments,
       coalesce((select json_agg(json_build_object('id', t.id, 'name', t.name, 'source', ct.source) order by t.name)
        from catalog_chat_tags ct join chat_tags t on t.id = ct.tag_id where ct.catalog_chat_id = cc.id), '[]'::json) as tags,
       rg.name as region_name
     from catalog_chats cc left join categories cat on cat.id = cc.category_id
     left join chat_regions rg on rg.id = cc.region_id
     ${where}
     order by coalesce(cc.title, cc.link), cc.id
     limit ${Math.trunc(page.limit)} offset ${Math.trunc(page.offset)}`,
    params,
    client,
  )
  return rows.map((r) => ({
    id: String(r.id),
    link: String(r.link),
    title: (r.title as string | null) ?? null,
    username: (r.username as string | null) ?? null,
    telegramId: (r.telegram_id as string | null) ?? null,
    categoryId: (r.category_id as string | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    note: String(r.note ?? ''),
    createdAt: ISO(r.created_at)!,
    tags: (r.tags as CatalogChatView['tags']) ?? [],
    region: r.region_id ? { id: String(r.region_id), name: String(r.region_name ?? '') } : null,
    taggedAt: ISO(r.tagged_at),
    tagError: (r.tag_error as string | null) ?? null,
    assignments: (r.assignments as CatalogChatView['assignments']).map((a) => ({
      ...a,
      nextAttemptAt: ISO(a.nextAttemptAt)!,
      joinedAt: ISO(a.joinedAt),
      leftAt: ISO(a.leftAt),
      checkedAt: ISO(a.checkedAt),
    })),
  }))
}

async function viewById(id: ID, client?: Queryable) {
  const [view] = await loadViews('where cc.id = $1', [id], client)
  if (!view) throw new ServiceError('Чат каталога не найден')
  return view
}

async function assertCategory(categoryId: ID | null, client?: Queryable) {
  if (categoryId === null) return
  if (typeof categoryId !== 'string' || !UUID_RE.test(categoryId)) throw new ServiceError('Категория не найдена', 'categoryId')
  if (!(await q1('select 1 from categories where id = $1', [categoryId], client))) throw new ServiceError('Категория не найдена', 'categoryId')
}

async function assertAccounts(accountIds: ID[], client?: Queryable) {
  if (accountIds.length === 0) return
  const found = await q1<{ n: number }>('select count(*)::int as n from telegram_accounts where id = any($1::uuid[])', [accountIds], client)
  if ((found?.n ?? 0) !== new Set(accountIds).size) throw new ServiceError('Один из аккаунтов не найден', 'accountIds')
}

async function enqueueReconcile(accountId: ID, client?: Queryable) {
  // Coalesce: one queued reconcile per account is enough.
  const exists = await q1(`select 1 from worker_commands where type = 'reconcile_chats' and account_id = $1 and status = 'pending'`, [accountId], client)
  if (exists) return false
  await q(`insert into worker_commands (type, account_id, payload) values ('reconcile_chats', $1, '{}'::jsonb)`, [accountId], client)
  await q(`select pg_notify('worker_commands', 'reconcile_chats')`, [], client)
  return true
}

/** New assignments are checked right away: the account may already be a member. */
async function forceRecheck(accountIds: ID[], client: Queryable) {
  if (accountIds.length === 0) return
  await q(`update telegram_accounts set chats_checked_at = null where id = any($1::uuid[])`, [accountIds], client)
}

type CoverageBucket = 'covered' | 'queued' | 'inactive' | 'failed' | 'joinable' | 'noLink'

interface CoverageRow {
  telegram_id: string
  title: string
  username: string | null
  catalog_chat_id: ID | null
  bucket: CoverageBucket
}

async function savedSpammers(categoryId: ID, client?: Queryable) {
  const rows = await q<{ account_id: ID }>(`select account_id from category_accounts where category_id = $1 and role = 'spammer' order by created_at`, [categoryId], client)
  return rows.map((r) => r.account_id)
}

/**
 * Classifies every chat of the category by whether a spammer can reply there. "Can reply" matches the delivery
 * runtime: the spammer has the chat with status active or stopped.
 */
async function coverageRows(categoryId: ID, spammerIds: ID[], client?: Queryable, onlyTelegramIds?: string[]): Promise<CoverageRow[]> {
  return q<CoverageRow>(
    `with cat_chats as (
       select distinct on (tc.telegram_id) tc.telegram_id, tc.title, lower(tc.username) as username
       from telegram_chats tc
       where tc.category_id = $1 and tc.status <> 'unavailable' and ($3::text[] is null or tc.telegram_id = any($3::text[]))
       order by tc.telegram_id, tc.updated_at desc
     ), linked as (
       select c.*,
         coalesce(
           (select cc.id from catalog_chats cc where cc.telegram_id = c.telegram_id limit 1),
           (select cc.id from catalog_chats cc where c.username is not null and cc.link_key = 'u:' || c.username),
           (select a.catalog_chat_id from catalog_assignments a join telegram_chats t on t.id = a.chat_id where t.telegram_id = c.telegram_id limit 1)
         ) as catalog_chat_id,
         (select array_agg(s.status) from telegram_chats s where s.account_id = any($2::uuid[]) and s.telegram_id = c.telegram_id) as member_statuses
       from cat_chats c
     )
     select l.telegram_id, l.title, l.username, l.catalog_chat_id,
       case
         when l.member_statuses && array['active','stopped'] then 'covered'
         when exists (select 1 from catalog_assignments a where a.catalog_chat_id = l.catalog_chat_id and a.account_id = any($2::uuid[]) and a.state in ('pending','kicked')) then 'queued'
         when l.member_statuses && array['pending'] then 'inactive'
         when exists (select 1 from catalog_assignments a where a.catalog_chat_id = l.catalog_chat_id and a.account_id = any($2::uuid[]) and a.state = 'failed') then 'failed'
         when l.catalog_chat_id is not null or l.username is not null then 'joinable'
         else 'noLink'
       end as bucket
     from linked l
     order by l.title`,
    [categoryId, spammerIds, onlyTelegramIds?.length ? onlyTelegramIds : null],
    client,
  )
}

/** Chats picked for "Общение в чатах"; undefined means every chat of the category. */
async function activityChatIds(categoryId: ID, client?: Queryable) {
  const row = await q1<{ chat_activity: unknown }>('select chat_activity from categories where id = $1', [categoryId], client)
  const ids = normalizeChatActivity(row?.chat_activity).chatIds
  return ids.length ? ids : undefined
}

export const catalogService: Pick<
  DataService,
  | 'listCatalog'
  | 'listCatalogPage'
  | 'listCategoryCatalog'
  | 'updateCategoryCatalog'
  | 'addCatalogChats'
  | 'getCatalogLinkMatches'
  | 'updateCatalogChat'
  | 'retryCatalogJoin'
  | 'deleteCatalogChat'
  | 'importChatsToCatalog'
  | 'suggestCategoryChats'
  | 'reconcileCatalogNow'
  | 'getJoinQueue'
  | 'getReplierCoverage'
  | 'joinSpammersToChats'
  | 'listExtraChats'
  | 'adoptExtraChats'
  | 'leaveExtraChats'
> = {
  async listCatalog(query: CatalogQuery = {}) {
    const { where, params } = catalogWhere(query)
    return loadViews(where, params)
  },

  async listCatalogPage(query: CatalogQuery = {}, page = 1, pageSize = 50) {
    const size = Math.min(200, Math.max(0, Math.trunc(Number(pageSize) || 0)))
    const current = Math.max(1, Math.trunc(Number(page) || 1))
    const { where, params } = catalogWhere(query)
    const [count, states, items] = await Promise.all([
      q1<{ n: number }>(`select count(*)::int as n from catalog_chats cc ${where}`, params),
      q<{ state: CatalogState; n: number }>(
        `select a.state, count(*)::int as n from catalog_assignments a join catalog_chats cc on cc.id = a.catalog_chat_id ${where} group by a.state`,
        params,
      ),
      size ? loadViews(where, params, undefined, { limit: size, offset: (current - 1) * size }) : Promise.resolve([]),
    ])
    const stateTotals: Record<CatalogState, number> = { joined: 0, pending: 0, kicked: 0, failed: 0 }
    for (const s of states) stateTotals[s.state] = s.n
    return { items, total: count?.n ?? 0, page: current, pageSize: size, stateTotals }
  },

  async listCategoryCatalog(categoryId) {
    await assertCategory(categoryId)
    return loadViews(
      'where exists (select 1 from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id and ccc.category_id = $1)',
      [categoryId],
    )
  },

  async updateCategoryCatalog(categoryId, catalogChatIds) {
    assertIds(catalogChatIds, 'Чаты')
    await assertCategory(categoryId)
    return tx(async (client) => {
      const found = await q<{ id: ID }>('select id from catalog_chats where id = any($1::uuid[])', [catalogChatIds], client)
      if (found.length !== new Set(catalogChatIds).size) throw new ServiceError('Один из чатов каталога не найден', 'catalogChatIds')
      await q('delete from category_catalog_chats where category_id = $1 and not (catalog_chat_id = any($2::uuid[]))', [categoryId, catalogChatIds], client)
      if (catalogChatIds.length) {
        await q(
          'insert into category_catalog_chats (category_id, catalog_chat_id) select $1, unnest($2::uuid[]) on conflict do nothing',
          [categoryId, catalogChatIds],
          client,
        )
      }
      await q(
        `update telegram_chats tc set category_id = $1, status = case when tc.status in ('pending','stopped') then 'active' else tc.status end, updated_at = now()
         where tc.id in (select ca.chat_id from catalog_assignments ca join category_catalog_chats ccc on ccc.catalog_chat_id = ca.catalog_chat_id where ccc.category_id = $1)
           and tc.category_id is null`,
        [categoryId],
        client,
      )
      return loadViews(
        'where exists (select 1 from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id and ccc.category_id = $1)',
        [categoryId],
        client,
      )
    })
  },

  async getCatalogLinkMatches(links) {
    const keys = new Set<string>()
    for (const line of (Array.isArray(links) ? links : []).slice(0, MAX_CATALOG_LINKS)) {
      try {
        keys.add(normalizeLink(String(line)).key)
      } catch {
        // Unparseable lines are reported by the dialog itself.
      }
    }
    if (keys.size === 0) return []
    const all = [...keys]
    const usernames = all.filter((k) => k.startsWith('u:')).map((k) => k.slice(2))
    const [catalog, joined] = await Promise.all([
      q<{ link_key: string; username: string | null; title: string | null; category_name: string | null; joined: number }>(
        `select cc.link_key, lower(cc.username) as username, cc.title, cat.name as category_name,
           (select count(*) from catalog_assignments a where a.catalog_chat_id = cc.id and a.state = 'joined')::int as joined
         from catalog_chats cc
         left join categories cat on cat.id = cc.category_id
         where cc.link_key = any($1::text[]) or lower(cc.username) = any($2::text[])`,
        [all, usernames],
      ),
      usernames.length
        ? q<{ username: string; title: string; accounts: number }>(
            `select lower(c.username) as username, max(c.title) as title, count(distinct c.account_id)::int as accounts
             from telegram_chats c
             where lower(c.username) = any($1::text[]) and c.status <> 'unavailable'
             group by lower(c.username)`,
            [usernames],
          )
        : Promise.resolve([]),
    ])
    const matches = new Map<string, CatalogLinkMatch>()
    for (const r of catalog) {
      const key = keys.has(r.link_key) ? r.link_key : `u:${r.username}`
      if (!keys.has(key)) continue
      matches.set(key, { key, source: 'catalog', title: r.title, categoryName: r.category_name, joinedAccounts: r.joined })
    }
    for (const r of joined) {
      const key = `u:${r.username}`
      if (matches.has(key)) continue
      matches.set(key, { key, source: 'accounts', title: r.title, categoryName: null, joinedAccounts: r.accounts })
    }
    return [...matches.values()]
  },

  async addCatalogChats(input) {
    const lines = (Array.isArray(input?.links) ? input.links : []).map((l) => String(l).trim()).filter(Boolean)
    if (lines.length === 0) throw new ServiceError('Укажите хотя бы одну ссылку', 'links')
    if (lines.length > MAX_CATALOG_LINKS) throw new ServiceError(`Не более ${MAX_CATALOG_LINKS} ссылок за раз`, 'links')
    const accountIds = [...new Set(input.accountIds ?? [])]
    assertIds(accountIds, 'Аккаунты')
    const note = String(input.note ?? '').slice(0, 500)
    const distribute = input.mode === 'distribute'
    const categoryId = input.categoryId ?? null

    const invalid: { link: string; error: string }[] = []
    const parsed = new Map<string, ReturnType<typeof normalizeLink>>()
    for (const line of lines) {
      try {
        const n = normalizeLink(line)
        parsed.set(n.key, n)
      } catch (err) {
        invalid.push({ link: line, error: err instanceof Error ? err.message : 'Некорректная ссылка' })
      }
    }

    let added = 0
    let updated = 0
    let assigned = 0
    let unassigned = 0
    let alreadyAssigned = 0
    await tx(async (client) => {
      await assertCategory(categoryId, client)
      await assertAccounts(accountIds, client)

      const entries = [...parsed.values()]
      const chatIds: ID[] = []
      for (let i = 0; i < entries.length; i += INSERT_CHUNK) {
        const chunk = entries.slice(i, i + INSERT_CHUNK)
        const rows = await q<{ id: ID; inserted: boolean }>(
          `insert into catalog_chats (link, link_key, username, invite_hash, category_id, note)
           select t.link, t.link_key, t.username, t.invite_hash, $5::uuid, $6
           from unnest($1::text[], $2::text[], $3::text[], $4::text[]) with ordinality as t(link, link_key, username, invite_hash, pos)
           order by t.pos
           on conflict (link_key) do update set
             category_id = coalesce(excluded.category_id, catalog_chats.category_id),
             note = case when excluded.note = '' then catalog_chats.note else excluded.note end,
             updated_at = now()
           returning id, (xmax = 0) as inserted`,
          [chunk.map((n) => n.link), chunk.map((n) => n.key), chunk.map((n) => n.username), chunk.map((n) => n.invite), categoryId, note],
          client,
        )
        for (const r of rows) {
          chatIds.push(r.id)
          if (r.inserted) added++
          else updated++
        }
      }

      if (categoryId && chatIds.length) {
        await q('insert into category_catalog_chats (category_id, catalog_chat_id) select $1, unnest($2::uuid[]) on conflict do nothing', [categoryId, chatIds], client)
        // Chats some account already joined start being monitored in the category right away.
        await q(
          `update telegram_chats set category_id = $1, status = case when status in ('pending','stopped') then 'active' else status end, updated_at = now()
           where id in (select chat_id from catalog_assignments where catalog_chat_id = any($2::uuid[]) and chat_id is not null) and category_id is null`,
          [categoryId, chatIds],
          client,
        )
      }

      let touched: ID[] = []
      if (accountIds.length && chatIds.length) {
        if (distribute) {
          const open = await q<{ id: ID }>(
            `select t.id from unnest($1::uuid[]) with ordinality as t(id, pos)
             where not exists (select 1 from catalog_assignments x where x.catalog_chat_id = t.id)
             order by t.pos`,
            [chatIds],
            client,
          )
          alreadyAssigned = chatIds.length - open.length
          // An inviter only needs the target chat (assigned by hand); bulk joins spent its Telegram limits and
          // turned it into a parser — it had 158 queued joins and lost the target chat it invites into.
          const inviters = await q<{ id: ID }>(`select id from telegram_accounts where id = any($1::uuid[]) and role = 'inviter'`, [accountIds], client)
          const bulkAccounts = accountIds.filter((a) => !inviters.some((i) => i.id === a))
          const plan = planDistribution(open.length, await freeSeats(bulkAccounts, client))
          unassigned = plan.unassigned
          if (plan.order.length) {
            await q(
              `insert into catalog_assignments (catalog_chat_id, account_id) select * from unnest($1::uuid[], $2::uuid[]) on conflict do nothing`,
              [open.slice(0, plan.order.length).map((r) => r.id), plan.order],
              client,
            )
          }
          assigned = plan.order.length
          touched = [...plan.counts].filter(([, n]) => n > 0).map(([id]) => id)
        } else {
          const row = await q1<{ n: number }>(
            `with ins as (
               insert into catalog_assignments (catalog_chat_id, account_id)
               select c, a from unnest($1::uuid[]) c cross join unnest($2::uuid[]) a
               on conflict do nothing returning 1
             ) select count(*)::int as n from ins`,
            [chatIds, accountIds],
            client,
          )
          assigned = row?.n ?? 0
          touched = accountIds
        }
      }

      await forceRecheck(touched, client)
      for (const id of touched) await enqueueReconcile(id, client)
      if (added || updated) {
        const parts = [`Каталог: добавлено ${added}, обновлено ${updated} чатов`]
        if (assigned) parts.push(distribute ? `распределено ${assigned} по ${touched.length} акк.` : `аккаунтов: ${accountIds.length}`)
        if (unassigned) parts.push(`без аккаунта ${unassigned} — не хватило мест`)
        await q(
          `insert into system_events (level, type, summary) values ($1, 'settings_changed', $2)`,
          [unassigned ? 'warning' : 'info', parts.join(' · ')],
          client,
        )
      }
    })
    return { added, updated, invalid, assigned, unassigned, alreadyAssigned }
  },

  async updateCatalogChat(id, patch) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError('Чат каталога не найден')
    return tx(async (client) => {
      const current = await q1<{ id: ID }>('select id from catalog_chats where id = $1 for update', [id], client)
      if (!current) throw new ServiceError('Чат каталога не найден')
      if (patch.categoryId !== undefined) {
        await assertCategory(patch.categoryId, client)
        await q('update catalog_chats set category_id = $2, updated_at = now() where id = $1', [id, patch.categoryId], client)
        // Chats already joined follow the catalog category unless an admin assigned something else by hand.
        if (patch.categoryId) {
          await q(
            `update telegram_chats set category_id = $2, status = case when status in ('pending','stopped') then 'active' else status end, updated_at = now()
             where id in (select chat_id from catalog_assignments where catalog_chat_id = $1 and chat_id is not null) and category_id is null`,
            [id, patch.categoryId],
            client,
          )
        }
      }
      if (patch.note !== undefined) await q('update catalog_chats set note = $2, updated_at = now() where id = $1', [id, String(patch.note).slice(0, 500)], client)
      if (patch.accountIds !== undefined) {
        assertIds(patch.accountIds, 'Аккаунты')
        await assertAccounts(patch.accountIds, client)
        const before = await q<{ account_id: ID }>('select account_id from catalog_assignments where catalog_chat_id = $1', [id], client)
        const added = patch.accountIds.filter((a) => !before.some((b) => b.account_id === a))
        await q('delete from catalog_assignments where catalog_chat_id = $1 and not (account_id = any($2::uuid[]))', [id, patch.accountIds], client)
        if (added.length) {
          await q(`insert into catalog_assignments (catalog_chat_id, account_id) select $1, unnest($2::uuid[]) on conflict do nothing`, [id, added], client)
          await forceRecheck(added, client)
          for (const a of added) await enqueueReconcile(a, client)
        }
      }
      return viewById(id, client)
    })
  },

  async retryCatalogJoin(catalogChatId, accountId) {
    const row = await q1<{ account_id: ID }>(
      `update catalog_assignments set state = 'pending', attempts = 0, last_error = null, next_attempt_at = now()
       where catalog_chat_id = $1 and account_id = $2 and state in ('failed','kicked','pending')
       returning account_id`,
      [catalogChatId, accountId],
    )
    if (!row) throw new ServiceError('Назначение не найдено или аккаунт уже в чате')
    await q(`update telegram_accounts set last_join_at = null where id = $1`, [accountId])
    await enqueueReconcile(accountId)
  },

  async getReplierCoverage(categoryId, spammerIds) {
    await assertCategory(categoryId)
    if (spammerIds) {
      assertIds(spammerIds, 'Чаттеры')
      await assertAccounts(spammerIds)
    }
    const ids = spammerIds ? [...new Set(spammerIds)] : await savedSpammers(categoryId)
    const rows = ids.length ? await coverageRows(categoryId, ids) : []
    const count = (b: CoverageBucket) => rows.filter((r) => r.bucket === b).length
    const seats = ids.length ? await freeSeats(ids) : []
    const spammerRows = ids.length
      ? await q<{ id: ID; display_name: string; chats: number }>(
          `select ta.id, ta.display_name,
             (select count(*) from telegram_chats s where s.account_id = ta.id and s.status in ('active','stopped')
                and s.telegram_id in (select telegram_id from telegram_chats c where c.category_id = $1 and c.status <> 'unavailable'))::int as chats
           from telegram_accounts ta where ta.id = any($2::uuid[])`,
          [categoryId, ids],
        )
      : []
    return {
      chats: rows.length,
      covered: count('covered'),
      queued: count('queued'),
      joinable: count('joinable'),
      inactive: count('inactive'),
      failed: count('failed'),
      noLink: count('noLink'),
      samples: rows.filter((r) => r.bucket !== 'covered' && r.bucket !== 'queued').slice(0, 5).map((r) => r.title),
      spammers: ids.map((id) => {
        const r = spammerRows.find((x) => x.id === id)
        return { accountId: id, name: r?.display_name ?? 'Аккаунт', chats: r?.chats ?? 0, freeSeats: Math.max(0, seats.find((s) => s.accountId === id)?.free ?? 0) }
      }),
    }
  },

  async joinSpammersToChats(categoryId, scope = 'all') {
    await assertCategory(categoryId)
    return tx(async (client) => {
      const spammers = await savedSpammers(categoryId, client)
      if (!spammers.length) throw new ServiceError('У категории не выбраны чаттеры — сначала выберите и сохраните их')
      const only = scope === 'activity' ? await activityChatIds(categoryId, client) : undefined
      const rows = await coverageRows(categoryId, spammers, client, only)

      // The spammer already sees the chat; it only has to be usable for replies (stopped = not parsed, still answerable).
      const inactive = rows.filter((r) => r.bucket === 'inactive').map((r) => r.telegram_id)
      const enabled = inactive.length
        ? (
            await q(
              `update telegram_chats set status = 'stopped', updated_at = now()
               where account_id = any($1::uuid[]) and telegram_id = any($2::text[]) and status = 'pending' returning id`,
              [spammers, inactive],
              client,
            )
          ).length
        : 0

      const failedIds = rows.filter((r) => r.bucket === 'failed' && r.catalog_chat_id).map((r) => r.catalog_chat_id!)
      const retried = failedIds.length
        ? (
            await q(
              `update catalog_assignments set state = 'pending', attempts = 0, last_error = null, next_attempt_at = now()
               where catalog_chat_id = any($1::uuid[]) and account_id = any($2::uuid[]) and state = 'failed' returning account_id`,
              [failedIds, spammers],
              client,
            )
          ).length
        : 0

      const joinable = rows.filter((r) => r.bucket === 'joinable')
      const needEntry = joinable.filter((r) => !r.catalog_chat_id && r.username)
      if (needEntry.length) {
        const created = await q<{ id: ID; link_key: string }>(
          `insert into catalog_chats (link, link_key, username, invite_hash, category_id, note, title, telegram_id)
           select 'https://t.me/' || u, 'u:' || u, u, null, $2, '', t, tid from unnest($1::text[], $3::text[], $4::text[]) as x(u, t, tid)
           on conflict (link_key) do update set telegram_id = coalesce(catalog_chats.telegram_id, excluded.telegram_id), updated_at = now()
           returning id, link_key`,
          [needEntry.map((r) => r.username), categoryId, needEntry.map((r) => r.title), needEntry.map((r) => r.telegram_id)],
          client,
        )
        const byKey = new Map(created.map((c) => [c.link_key, c.id]))
        for (const r of needEntry) r.catalog_chat_id = byKey.get(`u:${r.username}`) ?? null
      }
      const targets = joinable.map((r) => r.catalog_chat_id).filter((id): id is ID => !!id)
      let queued = 0
      let unassigned = 0
      let touched: ID[] = []
      if (targets.length) {
        await q('insert into category_catalog_chats (category_id, catalog_chat_id) select $1, unnest($2::uuid[]) on conflict do nothing', [categoryId, targets], client)
        const plan = planDistribution(targets.length, await freeSeats(spammers, client))
        if (plan.order.length) {
          await q(
            `insert into catalog_assignments (catalog_chat_id, account_id) select * from unnest($1::uuid[], $2::uuid[]) on conflict do nothing`,
            [targets.slice(0, plan.order.length), plan.order],
            client,
          )
        }
        queued = plan.order.length
        unassigned = plan.unassigned
        touched = [...plan.counts].filter(([, n]) => n > 0).map(([id]) => id)
      }
      if (retried) touched = [...new Set([...touched, ...spammers])]
      await forceRecheck(touched, client)
      for (const id of touched) await enqueueReconcile(id, client)

      const noLink = rows.filter((r) => r.bucket === 'noLink').length
      if (queued || retried || enabled) {
        await q(
          `insert into system_events (level, type, summary) values ($1, 'settings_changed', $2)`,
          [
            unassigned ? 'warning' : 'info',
            `Чаттеры категории: в очередь ${queued}, повтор ${retried}, включено ${enabled}${unassigned ? `, без места ${unassigned}` : ''}${noLink ? `, без ссылки ${noLink}` : ''}`,
          ],
          client,
        )
      }
      return { queued, retried, enabled, unassigned, noLink }
    })
  },

  async deleteCatalogChat(id) {
    const row = await q1('delete from catalog_chats where id = $1 returning id', [id])
    if (!row) throw new ServiceError('Чат каталога не найден')
  },

  async suggestCategoryChats(categoryId) {
    await assertCategory(categoryId)
    const category = await q1<{ name: string; description: string | null }>('select name, description from categories where id = $1', [categoryId])
    const chats = await q<{ id: ID; title: string | null; username: string | null }>('select id, title, username from catalog_chats order by title nulls last')
    if (!category || chats.length === 0) return { ids: [] }
    const ids = await pickRelevantChats({ name: category.name, description: category.description ?? '' }, chats)
    return { ids }
  },

  async importChatsToCatalog() {
    const before = await q1<{ n: number }>('select count(*)::int as n from catalog_chats')
    const accounts = await q<{ id: ID }>('select id from telegram_accounts')
    let linked = 0
    for (const a of accounts) linked += await adoptAccountChats(a.id)
    const after = await q1<{ n: number }>('select count(*)::int as n from catalog_chats')
    return { added: (after?.n ?? 0) - (before?.n ?? 0), linked }
  },

  async listExtraChats() {
    const rows = await q<Record<string, unknown>>(
      `select c.id, c.account_id, ta.display_name, c.title, c.username, c.type, c.status, c.member_since, cat.name as category_name,
         c.member_since > (select min(x.created_at) from telegram_chats x where x.account_id = c.account_id) + interval '5 minutes' as is_new
       from telegram_chats c
       join telegram_accounts ta on ta.id = c.account_id
       left join categories cat on cat.id = c.category_id
       where ${EXTRA_CHATS_WHERE}
       order by c.member_since desc
       limit 1000`,
    )
    return rows.map(
      (r): ExtraChatView => ({
        chatId: String(r.id),
        accountId: String(r.account_id),
        accountName: String(r.display_name),
        title: String(r.title),
        username: (r.username as string | null) ?? null,
        type: r.type as ExtraChatView['type'],
        categoryName: (r.category_name as string | null) ?? null,
        monitored: r.status === 'active',
        memberSince: ISO(r.member_since)!,
        isNew: !!r.is_new,
      }),
    )
  },

  async adoptExtraChats(chatIds, categoryId = null) {
    assertIds(chatIds, 'Чаты')
    if (chatIds.length === 0) throw new ServiceError('Выберите чаты')
    return tx(async (client) => {
      await assertCategory(categoryId, client)
      const chats = await q<ChatRow>(
        `select id, account_id, telegram_id, username, title, category_id from telegram_chats where id = any($1::uuid[]) and status <> 'unavailable'`,
        [chatIds],
        client,
      )
      const r = await adopt(chats, categoryId, client)
      await q(`insert into system_events (level, type, summary) values ('info', 'settings_changed', $1)`, [`Каталог: оставлено лишних чатов ${r.linked}`], client)
      return { adopted: r.linked }
    })
  },

  async leaveExtraChats(chatIds) {
    assertIds(chatIds, 'Чаты')
    if (chatIds.length === 0) throw new ServiceError('Выберите чаты')
    if (chatIds.length > 100) throw new ServiceError('Не более 100 чатов за раз')
    return tx(async (client) => {
      const chats = await q<{ id: ID; account_id: ID }>(
        `select id, account_id from telegram_chats where id = any($1::uuid[]) and status <> 'unavailable'`,
        [chatIds],
        client,
      )
      for (const c of chats) {
        await q(`insert into worker_commands (type, account_id, payload) values ('leave_chat', $1, $2::jsonb)`, [c.account_id, JSON.stringify({ chatId: c.id })], client)
      }
      if (chats.length) await q(`select pg_notify('worker_commands', 'leave_chat')`, [], client)
      return { queued: chats.length }
    })
  },

  async reconcileCatalogNow(accountId) {
    const accounts = accountId
      ? [{ id: accountId }]
      : await q<{ id: ID }>(`select id from telegram_accounts where session_encrypted is not null and status = 'active'`)
    let queued = 0
    for (const a of accounts) if (await enqueueReconcile(a.id)) queued++
    return { queued }
  },

  async getJoinQueue() {
    const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
    // Mirrors joinDue/accountsDueForCatalog so the forecast matches what the worker will actually do.
    const intervalSeconds = Math.max(30, settings?.joinIntervalSeconds ?? 300)
    const syncMinutes = Math.max(5, settings?.chatSyncIntervalMinutes ?? 30)
    const autoRejoin = !!settings?.autoRejoinKicked
    const queuedStates = autoRejoin ? ['pending', 'kicked'] : ['pending']

    const [rows, items] = await Promise.all([
      q<Record<string, unknown>>(
        `select ta.id, ta.display_name, ta.status, (ta.session_encrypted is not null) as has_session,
           wc.name as work_category_name, ta.last_join_at, ta.chats_checked_at, now() as db_now,
           ${MEMBER_CHATS_SQL} as member_chats, ${RESERVED_SEATS_SQL} as reserved_seats,
           count(x.*) filter (where x.state = 'joined')::int as joined,
           count(x.*) filter (where x.state = any($1::text[]))::int as queued,
           count(x.*) filter (where x.state = 'kicked')::int as kicked,
           count(x.*) filter (where x.state = 'failed')::int as failed,
           min(x.next_attempt_at) filter (where x.state = any($1::text[])) as next_due_at
         from telegram_accounts ta
         left join categories wc on wc.id = ta.work_category_id
         left join catalog_assignments x on x.account_id = ta.id
         group by ta.id, wc.name
         order by ta.created_at`,
        [queuedStates],
      ),
      q<Record<string, unknown>>(
        `select * from (
           select x.account_id, x.catalog_chat_id, cc.title, cc.link, x.state, x.next_attempt_at, x.attempts, x.last_error,
             (x.state = any($1::text[])) as is_queued,
             row_number() over (partition by x.account_id, (x.state = any($1::text[])) order by x.next_attempt_at, cc.created_at) as rn
           from catalog_assignments x join catalog_chats cc on cc.id = x.catalog_chat_id
           where x.state <> 'joined'
         ) t where rn <= 6`,
        [queuedStates],
      ),
    ])

    const toItem = (r: Record<string, unknown>): JoinQueueItem => ({
      catalogChatId: String(r.catalog_chat_id),
      title: (r.title as string | null) ?? null,
      link: String(r.link),
      state: r.state as CatalogState,
      nextAttemptAt: ISO(r.next_attempt_at)!,
      attempts: Number(r.attempts ?? 0),
      lastError: (r.last_error as string | null) ?? null,
    })

    const accounts = rows.map((r): JoinQueueAccount => {
      const now = (r.db_now as Date).getTime()
      const lastJoin = r.last_join_at ? (r.last_join_at as Date).getTime() : null
      const queued = Number(r.queued)
      let nextJoin: number | null = null
      if (queued > 0) {
        const paceReady = lastJoin === null ? now : lastJoin + intervalSeconds * 1000
        const firstDue = r.next_due_at ? (r.next_due_at as Date).getTime() : now
        nextJoin = Math.max(now, paceReady, firstDue)
      }
      const checked = r.chats_checked_at ? (r.chats_checked_at as Date).getTime() : null
      const mine = items.filter((i) => i.account_id === r.id)
      return {
        accountId: String(r.id),
        accountName: String(r.display_name),
        workCategoryName: (r.work_category_name as string | null) ?? null,
        status: r.status as AccountStatus,
        hasSession: !!r.has_session,
        joined: Number(r.joined),
        queued,
        kicked: Number(r.kicked),
        failed: Number(r.failed),
        memberChats: Number(r.member_chats),
        freeSeats: Math.max(0, ACCOUNT_CHAT_LIMIT - Number(r.member_chats) - Number(r.reserved_seats)),
        lastJoinAt: ISO(r.last_join_at),
        nextJoinAt: nextJoin === null ? null : new Date(nextJoin).toISOString(),
        finishAt: nextJoin === null ? null : new Date(nextJoin + (queued - 1) * intervalSeconds * 1000).toISOString(),
        floodUntil: lastJoin !== null && lastJoin > now ? new Date(lastJoin).toISOString() : null,
        checkedAt: ISO(r.chats_checked_at),
        nextCheckAt: new Date(checked === null ? now : Math.max(now, checked + syncMinutes * 60_000)).toISOString(),
        upcoming: mine.filter((i) => i.is_queued).map(toItem),
        problems: mine.filter((i) => !i.is_queued).map(toItem),
      }
    })

    return { joinIntervalSeconds: intervalSeconds, chatSyncIntervalMinutes: syncMinutes, autoRejoinKicked: autoRejoin, joinsPaused: !!settings?.joinsPaused, accounts }
  },
}

interface ChatRow {
  id: ID
  account_id: ID
  telegram_id: string
  username: string | null
  title: string
  category_id: ID | null
}

/** Records chats the accounts already belong to as catalog entries assigned to those accounts. */
async function adopt(chats: ChatRow[], categoryId: ID | null, client: Queryable) {
  let added = 0
  let linked = 0
  for (const c of chats) {
    const key = c.username ? `u:${c.username.toLowerCase()}` : `id:${c.telegram_id}`
    const link = c.username ? `https://t.me/${c.username}` : c.title
    const row = await q1<{ id: ID; inserted: boolean }>(
      `insert into catalog_chats (link, link_key, username, telegram_id, title, category_id)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (link_key) do update set telegram_id = coalesce(catalog_chats.telegram_id, excluded.telegram_id),
         title = excluded.title, category_id = coalesce(catalog_chats.category_id, excluded.category_id), updated_at = now()
       returning id, (xmax = 0) as inserted`,
      [link, key, c.username, c.telegram_id, c.title, categoryId ?? c.category_id],
      client,
    )
    if (categoryId) {
      await q(
        `update telegram_chats set category_id = $2, status = case when status in ('pending','stopped') then 'active' else status end, updated_at = now()
         where id = $1 and category_id is null`,
        [c.id, categoryId],
        client,
      )
    }
    if (row!.inserted) added++
    const a = await q(
      `insert into catalog_assignments (catalog_chat_id, account_id, state, chat_id, joined_at, checked_at)
       values ($1, $2, 'joined', $3, now(), now()) on conflict do nothing returning 1`,
      [row!.id, c.account_id, c.id],
      client,
    )
    linked += a.length
  }
  return { added, linked }
}
