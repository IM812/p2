import { nodeLog } from '../lib/runtime/node-log'
import { q } from '../lib/server/db'

/** Nodes send a heartbeat every 15 s; three missed in a row means the node is down or cannot reach the database. */
export const NODE_OFFLINE_SECONDS = 45

interface NodeRow {
  id: string
  silent_seconds: number | null
  accounts: number
}

/**
 * Runs on the primary worker. Writes a journal entry when a node stops reporting (its accounts stop receiving messages
 * and actions for them are put on hold) and when it comes back. The first pass only reports nodes that are already down
 * while holding accounts, so a restart of the primary does not repeat «back online» for every node.
 */
export function createNodeWatcher() {
  const online = new Map<string, boolean>()

  return async function watchNodes() {
    const rows = await q<NodeRow>(
      `select n.id, extract(epoch from now() - n.last_seen_at)::int as silent_seconds,
              (select count(*)::int from telegram_accounts a where a.node_id = n.id) as accounts
         from worker_nodes n`,
    )
    const seen = new Set<string>()
    for (const n of rows) {
      seen.add(n.id)
      const alive = n.silent_seconds !== null && n.silent_seconds <= NODE_OFFLINE_SECONDS
      const before = online.get(n.id)
      online.set(n.id, alive)
      if (before === alive) continue
      if (!alive && (before === true || n.accounts > 0)) {
        await nodeLog({
          level: 'error',
          node: n.id,
          scope: 'status',
          message:
            n.silent_seconds === null
              ? `ещё ни разу не выходила на связь, аккаунтов на ней: ${n.accounts}`
              : `не отвечает ${n.silent_seconds} с, аккаунтов на ней: ${n.accounts} — их сообщения не приходят, действия отложены`,
          details: { silentSeconds: n.silent_seconds, accounts: n.accounts },
          key: `${n.id}|status|offline`,
        })
      } else if (alive && before === false) {
        await nodeLog({ level: 'info', node: n.id, scope: 'status', message: 'снова на связи', journal: true, details: { accounts: n.accounts } })
      }
    }
    for (const id of [...online.keys()]) if (!seen.has(id)) online.delete(id)
  }
}
