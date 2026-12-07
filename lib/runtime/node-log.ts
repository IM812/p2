import type { ID } from '../types'
import { errorText, logEvent } from './events'

export type NodeLogLevel = 'info' | 'warning' | 'error'

export interface NodeLogEntry {
  level: NodeLogLevel
  /** Node the traffic belongs to (its id), whichever host writes the line. */
  node: string
  /** What part of the node traffic: relay, relay-client, db, heartbeat, reconcile, status. */
  scope: string
  message: string
  accountId?: ID | null
  details?: Record<string, unknown>
  /** Lines with the same key reach the panel journal at most once per JOURNAL_THROTTLE_MS. Defaults to node+scope+message. */
  key?: string
  /** Also write info lines to the panel journal (start, back online). Warnings and errors always go there. */
  journal?: boolean
}

/** One failing node must not flood system_events: repeats of the same problem are counted and reported once per window. */
export const JOURNAL_THROTTLE_MS = 5 * 60_000

const lastJournaled = new Map<string, { at: number; suppressed: number }>()

const host = () => process.env.NODE_ID?.trim() || 'primary'

function consoleLine(e: NodeLogEntry) {
  const extra = { ...(e.accountId ? { account: e.accountId } : {}), ...e.details }
  const tail = Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : ''
  return `[node:${e.node}] [${e.scope}] ${e.level.toUpperCase()} ${e.message}${tail} (host=${host()})`
}

/** Returns how many identical lines were swallowed since the last one, or null while the key is still throttled. */
export function takeJournalSlot(key: string, now = Date.now()) {
  const prev = lastJournaled.get(key)
  if (prev && now - prev.at < JOURNAL_THROTTLE_MS) {
    prev.suppressed++
    return null
  }
  lastJournaled.set(key, { at: now, suppressed: 0 })
  if (lastJournaled.size > 2000) {
    for (const [k, v] of lastJournaled) if (now - v.at >= JOURNAL_THROTTLE_MS) lastJournaled.delete(k)
  }
  return prev?.suppressed ?? 0
}

/**
 * Every line goes to stdout (journald on the servers: `journalctl -u telegram-node`), so the full request trail is always
 * there. Warnings and errors also land in the panel journal as «Событие ноды», throttled per problem.
 */
export async function nodeLog(e: NodeLogEntry) {
  const line = consoleLine(e)
  if (e.level === 'error') console.error(line)
  else if (e.level === 'warning') console.warn(line)
  else console.log(line)

  if (e.level === 'info' && !e.journal) return
  const suppressed = takeJournalSlot(e.key ?? `${e.node}|${e.scope}|${e.message}`)
  if (suppressed === null) return
  await logEvent({
    level: e.level,
    type: 'node_event',
    accountId: e.accountId ?? null,
    summary: `Нода ${e.node}: ${e.message}`,
    details: {
      node: e.node,
      scope: e.scope,
      host: host(),
      ...(suppressed > 0 ? { repeatsSinceLastEntry: suppressed } : {}),
      ...e.details,
    },
  }).catch((err) => console.error(`[node:${e.node}] could not write the journal entry`, errorText(err)))
}

export function resetNodeLogThrottle() {
  lastJournaled.clear()
}
