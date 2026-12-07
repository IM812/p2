import 'server-only'
import { ServiceError, type WorkerResources } from '../api/service'
import { type ImportStatus, NODE_ID_RE, type NodeAccount, type NodesApi, type WorkerNode, planDistribution } from '../api/nodes'
import { NODE_HANDOVER_SECONDS } from '../runtime/tg-route'
import type { AccountStatus, ID } from '../types'
import { q, q1 } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ASSIGN = 5000

function assertNodeId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !NODE_ID_RE.test(id)) throw new ServiceError('Некорректный идентификатор ноды')
}

const resourcesOf = (info: Record<string, unknown> | null | undefined) =>
  info?.resources && typeof info.resources === 'object' ? (info.resources as WorkerResources) : null

export const nodesService: NodesApi = {
  async getNodes() {
    const [nodes, accounts, primary, cleanup] = await Promise.all([
      q<Record<string, unknown>>(
        `select n.*, coalesce(n.last_seen_at > now() - interval '45 seconds', false) as online,
                (select count(*)::int from telegram_accounts a where a.node_id = n.id) as assigned
           from worker_nodes n order by n.id`,
      ),
      q<Record<string, unknown>>(
        `select a.id, a.display_name, a.username, a.phone_masked, a.status, a.node_id,
                (coalesce(a.proxy_url, '') <> '') as has_proxy, (a.session_encrypted is not null) as authorized,
                coalesce(a.node_assigned_at > now() - make_interval(secs => $1), false) as moving,
                exists (select 1 from worker_commands w where w.account_id = a.id and w.type = 'leave_all' and w.status in ('pending', 'running')) as cleaning
           from telegram_accounts a order by a.node_id nulls first, a.display_name`,
        [NODE_HANDOVER_SECONDS],
      ),
      q1<{ online: boolean; info: Record<string, unknown> | null }>(
        `select last_seen_at > now() - interval '45 seconds' as online, info from worker_heartbeats
          where coalesce(info->>'mode', 'vps') = 'vps' order by last_seen_at desc limit 1`,
      ),
      q<{ status: string; n: number }>(
        `select w.status, count(*)::int as n from worker_commands w
           join telegram_accounts a on a.id = w.account_id and a.node_id is not null
          where w.type = 'leave_all' and (w.status in ('pending', 'running') or w.created_at > now() - interval '24 hours')
          group by w.status`,
      ),
    ])
    const cleanupCounts = Object.fromEntries(cleanup.map((c) => [c.status, c.n]))
    const mappedNodes: WorkerNode[] = nodes.map((n) => {
      const info = (n.info ?? {}) as Record<string, unknown>
      return {
        id: String(n.id),
        title: String(n.title || n.id),
        publicIp: (n.public_ip as string | null) ?? null,
        socksPort: (n.socks_port as number | null) ?? null,
        maxAccounts: Number(n.max_accounts),
        online: !!n.online,
        startedAt: n.started_at ? new Date(n.started_at as string).toISOString() : null,
        lastSeenAt: n.last_seen_at ? new Date(n.last_seen_at as string).toISOString() : null,
        assignedAccounts: Number(n.assigned ?? 0),
        connectedAccounts: n.online ? Number(info.connectedAccounts ?? 0) : 0,
        monitoredChats: n.online ? Number(info.monitoredChats ?? 0) : 0,
        resources: n.online ? resourcesOf(info) : null,
        registeredAt: new Date(n.registered_at as string).toISOString(),
      }
    })
    const mappedAccounts: NodeAccount[] = accounts.map((a) => ({
      id: a.id as ID,
      displayName: String(a.display_name ?? ''),
      username: (a.username as string | null) ?? null,
      phoneMasked: String(a.phone_masked ?? ''),
      status: a.status as AccountStatus,
      nodeId: (a.node_id as string | null) ?? null,
      hasOwnProxy: !!a.has_proxy,
      moving: !!a.moving,
      authorized: !!a.authorized,
      cleaning: !!a.cleaning,
    }))
    const info = primary?.info ?? {}
    return {
      cleanup: {
        pending: cleanupCounts.pending ?? 0,
        running: cleanupCounts.running ?? 0,
        done: cleanupCounts.done ?? 0,
        failed: cleanupCounts.failed ?? 0,
      },
      nodes: mappedNodes,
      primary: {
        online: !!primary?.online,
        connectedAccounts: primary?.online ? Number(info.connectedAccounts ?? 0) : 0,
        relayedAccounts: primary?.online ? Number(info.relayedAccounts ?? 0) : 0,
        assignedAccounts: mappedAccounts.filter((a) => !a.nodeId).length,
        resources: primary?.online ? resourcesOf(info) : null,
      },
      accounts: mappedAccounts,
    }
  },

  async updateNode(id, input) {
    assertNodeId(id)
    const title = input.title === undefined ? null : String(input.title).trim().slice(0, 80)
    let max: number | null = null
    if (input.maxAccounts !== undefined) {
      max = Number(input.maxAccounts)
      if (!Number.isInteger(max) || max < 0 || max > 5000) throw new ServiceError('Лимит аккаунтов: целое число от 0 до 5000', 'maxAccounts')
    }
    const row = await q1(
      `update worker_nodes set title = coalesce($2, title), max_accounts = coalesce($3, max_accounts), updated_at = now()
        where id = $1 returning id`,
      [id, title, max],
    )
    if (!row) throw new ServiceError('Нода не найдена')
  },

  async deleteNode(id) {
    assertNodeId(id)
    const used = await q1<{ n: number }>('select count(*)::int as n from telegram_accounts where node_id = $1', [id])
    if (used && used.n > 0) throw new ServiceError(`На ноде ${used.n} аккаунтов. Сначала перенесите их на другую ноду или на основной сервер.`)
    await q('delete from worker_nodes where id = $1', [id])
  },

  async assignAccountsToNode({ accountIds, nodeId }) {
    if (!Array.isArray(accountIds) || accountIds.length === 0) throw new ServiceError('Выберите аккаунты')
    if (accountIds.length > MAX_ASSIGN) throw new ServiceError(`Не больше ${MAX_ASSIGN} аккаунтов за раз`)
    if (!accountIds.every((id) => typeof id === 'string' && UUID_RE.test(id))) throw new ServiceError('Некорректный идентификатор аккаунта')
    if (nodeId !== null) {
      assertNodeId(nodeId)
      const node = await q1('select id from worker_nodes where id = $1', [nodeId])
      if (!node) throw new ServiceError('Нода не найдена')
    }
    // Only real moves restart the handover window; re-assigning to the same node changes nothing.
    const rows = await q(
      `update telegram_accounts set node_id = $2, node_assigned_at = now(), updated_at = now()
        where id = any($1::uuid[]) and node_id is distinct from $2 returning id`,
      [accountIds, nodeId],
    )
    return { moved: rows.length }
  },

  async distributeAccounts() {
    const [nodes, accounts] = await Promise.all([
      q<{ id: string; assigned: number; max: number }>(
        `select n.id, n.max_accounts as max, (select count(*)::int from telegram_accounts a where a.node_id = n.id) as assigned
           from worker_nodes n
          where n.last_seen_at > now() - interval '45 seconds' and n.public_ip is not null and n.socks_password_encrypted is not null
          order by n.id`,
      ),
      q<{ id: ID }>(`select id from telegram_accounts where node_id is null and session_encrypted is not null order by created_at`),
    ])
    if (nodes.length === 0) throw new ServiceError('Нет работающих нод: запустите агент хотя бы на одной ноде')
    const plan = planDistribution(nodes, accounts.map((a) => a.id))
    const perNode: Record<string, number> = {}
    for (const n of nodes) {
      const ids = [...plan].filter(([, node]) => node === n.id).map(([id]) => id)
      if (ids.length === 0) continue
      const rows = await q(
        `update telegram_accounts set node_id = $2, node_assigned_at = now(), updated_at = now()
          where id = any($1::uuid[]) and node_id is null returning id`,
        [ids, n.id],
      )
      perNode[n.id] = rows.length
    }
    const moved = Object.values(perNode).reduce((s, n) => s + n, 0)
    return { moved, perNode, left: accounts.length - moved }
  },

  async cleanAccounts({ accountIds, allOnNodes }) {
    const ids = allOnNodes ? null : accountIds
    if (!allOnNodes) {
      if (!Array.isArray(ids) || ids.length === 0) throw new ServiceError('Выберите аккаунты')
      if (ids.length > MAX_ASSIGN) throw new ServiceError(`Не больше ${MAX_ASSIGN} аккаунтов за раз`)
      if (!ids.every((id) => typeof id === 'string' && UUID_RE.test(id))) throw new ServiceError('Некорректный идентификатор аккаунта')
    }
    // node_id is not null keeps the primary server's own accounts out of reach whatever the caller sends.
    const rows = await q(
      `insert into worker_commands (type, account_id, payload)
       select 'leave_all', a.id, '{}'::jsonb from telegram_accounts a
        where a.node_id is not null and a.session_encrypted is not null
          and ($1::uuid[] is null or a.id = any($1::uuid[]))
          and not exists (select 1 from neurocomment_accounts na where na.account_id = a.id)
          and not exists (select 1 from repost_accounts ra where ra.account_id = a.id)
          and not exists (select 1 from category_accounts ca where ca.account_id = a.id)
          and not exists (select 1 from worker_commands w where w.type = 'leave_all' and w.account_id = a.id and w.status in ('pending', 'running'))
        returning id`,
      [ids],
    )
    if (rows.length) await q(`select pg_notify('worker_commands', 'leave_all')`)
    return { queued: rows.length, skipped: (ids ? ids.length : 0) - rows.length }
  },

  async getAccountImport() {
    const [pacing, counts, recent] = await Promise.all([
      q1<{ enabled: boolean; interval_minutes: number; next_run_at: string }>('select enabled, interval_minutes, next_run_at from account_import_pacing where id = 1'),
      q<{ status: ImportStatus; n: number }>('select status, count(*)::int as n from account_import_queue group by status'),
      q<Record<string, unknown>>(
        `select id, source, display_name, username, status, node_id, error, done_at from account_import_queue
          where status in ('done', 'failed', 'importing') order by coalesce(done_at, locked_at) desc nulls last limit 12`,
      ),
    ])
    const byStatus: Record<ImportStatus, number> = { pending: 0, importing: 0, done: 0, failed: 0, skipped: 0 }
    for (const c of counts) byStatus[c.status] = c.n
    return {
      enabled: pacing?.enabled ?? false,
      intervalMinutes: pacing?.interval_minutes ?? 4,
      nextRunAt: pacing?.next_run_at ? new Date(pacing.next_run_at).toISOString() : null,
      counts: byStatus,
      recent: recent.map((r) => ({
        id: String(r.id),
        source: String(r.source ?? ''),
        displayName: String(r.display_name),
        username: (r.username as string | null) ?? null,
        status: r.status as ImportStatus,
        nodeId: (r.node_id as string | null) ?? null,
        error: (r.error as string | null) ?? null,
        doneAt: r.done_at ? new Date(r.done_at as string).toISOString() : null,
      })),
    }
  },

  async setAccountImport(input) {
    let interval: number | null = null
    if (input?.intervalMinutes !== undefined) {
      interval = Number(input.intervalMinutes)
      if (!Number.isInteger(interval) || interval < 1 || interval > 240) throw new ServiceError('Пауза между аккаунтами: от 1 до 240 минут', 'intervalMinutes')
    }
    const enabled = input?.enabled === undefined ? null : !!input.enabled
    await q(
      `update account_import_pacing set enabled = coalesce($1, enabled), interval_minutes = coalesce($2, interval_minutes),
         next_run_at = case when $2::int is not null then least(next_run_at, now() + make_interval(mins => $2::int)) else next_run_at end
        where id = 1`,
      [enabled, interval],
    )
  },

  async retryAccountImport() {
    const rows = await q(
      `update account_import_queue set status = 'pending', attempts = 0, error = null, done_at = null
        where status = 'failed' and coalesce(error, '') not like 'Сессия недействительна%' returning id`,
    )
    return { requeued: rows.length }
  },
}
