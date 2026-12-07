import { q1 } from '../server/db'
import type { ParsedProxy } from '../telegram-proxy'
import type { ID } from '../types'
import { decryptSession } from './crypto'
import { resolveProxy } from './tg-client'

/** Set only on node agents (NODE_ID in their .env); the primary worker and the panel have none. */
export const currentNodeId = () => process.env.NODE_ID?.trim() || null

export const RELAY_USERNAME = 'tg'

/**
 * After an account moves between hosts nothing touches it for this long: every host reconciles every 20 s, so by then
 * the previous one has dropped its connection and the session never runs from two IPs at once.
 */
export const NODE_HANDOVER_SECONDS = 45

export class AccountMovingError extends Error {
  constructor() {
    super('Аккаунт переезжает на другую ноду — повторите через минуту.')
    this.name = 'AccountMovingError'
  }
}

export class NodeUnavailableError extends Error {
  constructor(nodeId: string) {
    super(`Нода «${nodeId}» ещё не зарегистрировалась (нет IP или пароля релея). Действие отложено, чтобы аккаунт не вышел в Telegram с чужого IP.`)
    this.name = 'NodeUnavailableError'
  }
}

interface RouteRow {
  proxy_url: string | null
  node_id: string | null
  public_ip: string | null
  socks_port: number | null
  socks_password_encrypted: string | null
  moving: boolean
}

/**
 * The proxy an account must use from this process, so Telegram always sees the same IP for it:
 *   1. its own proxy, from any host;
 *   2. otherwise, for an account pinned to another node — that node's SOCKS5 relay (exits from the node's IP);
 *   3. otherwise the host default (TELEGRAM_PROXY or direct).
 * A pinned account whose node is not registered yet never falls back to going direct.
 */
export async function accountProxy(accountId: ID): Promise<ParsedProxy | null> {
  const row = await q1<RouteRow>(
    `select a.proxy_url, a.node_id, n.public_ip, n.socks_port, n.socks_password_encrypted,
            coalesce(a.node_assigned_at > now() - make_interval(secs => $2), false) as moving
       from telegram_accounts a left join worker_nodes n on n.id = a.node_id
      where a.id = $1`,
    [accountId, NODE_HANDOVER_SECONDS],
  )
  if (!row) return resolveProxy(null)
  if (row.moving) throw new AccountMovingError()
  if (row.proxy_url?.trim()) return resolveProxy(row.proxy_url)
  if (!row.node_id || row.node_id === currentNodeId()) return resolveProxy(null)
  if (!row.public_ip || !row.socks_port || !row.socks_password_encrypted) throw new NodeUnavailableError(row.node_id)
  return {
    kind: 'socks',
    ip: row.public_ip,
    port: row.socks_port,
    socksType: 5,
    username: RELAY_USERNAME,
    password: decryptSession(row.socks_password_encrypted),
    timeout: 10,
  }
}

/** Node an account is pinned to, null — the primary worker. */
export async function accountNode(accountId: ID) {
  const row = await q1<{ node_id: string | null }>('select node_id from telegram_accounts where id = $1', [accountId])
  return row?.node_id ?? null
}
