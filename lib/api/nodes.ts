import type { AccountStatus, ID } from '../types'
import type { WorkerResources } from './service'

export interface WorkerNode {
  /** NODE_ID из .env ноды. */
  id: string
  title: string
  publicIp: string | null
  socksPort: number | null
  maxAccounts: number
  online: boolean
  startedAt: string | null
  lastSeenAt: string | null
  /** Закреплено за нодой в базе. */
  assignedAccounts: number
  /** Держит живое подключение прямо сейчас (по последнему heartbeat). */
  connectedAccounts: number
  monitoredChats: number
  resources: WorkerResources | null
  registeredAt: string
}

export interface NodeAccount {
  id: ID
  displayName: string
  username: string | null
  phoneMasked: string
  status: AccountStatus
  /** null — основной сервер. */
  nodeId: string | null
  /** Свой прокси аккаунта: он и задаёт IP, нода только держит подключение. */
  hasOwnProxy: boolean
  /** Переезжает между нодами: пока прежняя нода не отключила его, никто от его имени не действует. */
  moving: boolean
  authorized: boolean
  /** Очистка аккаунта (выход из всех чатов, каналов и диалогов) стоит в очереди или идёт. */
  cleaning: boolean
}

export interface CleanupProgress {
  pending: number
  running: number
  done: number
  failed: number
}

export interface NodesOverview {
  /** Очистка аккаунтов на нодах за последние сутки. */
  cleanup: CleanupProgress
  nodes: WorkerNode[]
  primary: { online: boolean; connectedAccounts: number; assignedAccounts: number; relayedAccounts: number; resources: WorkerResources | null }
  accounts: NodeAccount[]
}

export type ImportStatus = 'pending' | 'importing' | 'done' | 'failed' | 'skipped'

export interface ImportItem {
  id: ID
  source: string
  displayName: string
  username: string | null
  status: ImportStatus
  nodeId: string | null
  error: string | null
  doneAt: string | null
}

export interface AccountImportOverview {
  enabled: boolean
  intervalMinutes: number
  nextRunAt: string | null
  counts: Record<ImportStatus, number>
  /** Последние перенесённые и с ошибками — для ленты на странице. */
  recent: ImportItem[]
}

export interface NodesApi {
  getAccountImport(): Promise<AccountImportOverview>
  setAccountImport(input: { enabled?: boolean; intervalMinutes?: number }): Promise<void>
  /** Возвращает упавшие из-за сети строки в очередь; отозванные сессии не трогает. */
  retryAccountImport(): Promise<{ requeued: number }>
  getNodes(): Promise<NodesOverview>
  updateNode(id: string, input: { title?: string; maxAccounts?: number }): Promise<void>
  /** Только ноду без аккаунтов: иначе они без предупреждения сменили бы IP. */
  deleteNode(id: string): Promise<void>
  /** nodeId null — вернуть на основной сервер. */
  assignAccountsToNode(input: { accountIds: ID[]; nodeId: string | null }): Promise<{ moved: number }>
  /** Раскладывает авторизованные аккаунты основного сервера по работающим нодам с учётом их лимитов. */
  distributeAccounts(): Promise<{ moved: number; perNode: Record<string, number>; left: number }>
  /**
   * Ставит в фоновую очередь очистку аккаунтов: выйти из всех чатов, каналов и диалогов, сами аккаунты остаются.
   * Касается только аккаунтов на нодах — аккаунты основного сервера не очищаются ни при каком выборе.
   */
  cleanAccounts(input: { accountIds?: ID[]; allOnNodes?: boolean }): Promise<{ queued: number; skipped: number }>
}

export const NODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

/**
 * Each account goes to the node with the lowest fill ratio that still has room, so nodes of different sizes fill
 * evenly. Returns accountId → nodeId; accounts that fit nowhere are left out.
 */
export function planDistribution(nodes: { id: string; assigned: number; max: number }[], accountIds: ID[]) {
  const load = nodes.filter((n) => n.max > 0).map((n) => ({ ...n }))
  const plan = new Map<ID, string>()
  for (const accountId of accountIds) {
    let best: (typeof load)[number] | null = null
    for (const n of load) {
      if (n.assigned >= n.max) continue
      if (!best || n.assigned / n.max < best.assigned / best.max) best = n
    }
    if (!best) break
    best.assigned++
    plan.set(accountId, best.id)
  }
  return plan
}
