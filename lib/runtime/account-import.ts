import { randomUUID } from 'node:crypto'
import { planDistribution } from '../api/nodes'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { decryptSession } from './crypto'
import { errorText, logEvent, telegramErrorCode } from './events'
import { importSessionString } from './tg-auth'
import { REVOKED } from './tg-client'

interface QueueRow {
  id: ID
  source: string
  display_name: string
  phone: string | null
  telegram_user_id: string | null
  api_id: string | null
  api_hash_encrypted: string | null
  session_encrypted: string
  alt_session_encrypted: string | null
  attempts: number
  account_id: ID | null
}

/** Removes the half-created account an interrupted attempt left behind, so the retry does not mistake it for a duplicate. */
async function dropLeftoverAccount(accountId: ID | null) {
  if (!accountId) return
  await q(`delete from telegram_accounts where id = $1 and session_encrypted is null and status = 'connecting'`, [accountId]).catch(() => {})
}

/**
 * Called once when the worker starts: anything still marked as importing belonged to the previous process, which can no
 * longer finish it. The rows go straight back to the queue instead of waiting out the stale-lock window.
 */
export async function releaseInterruptedImports() {
  const rows = await q<{ id: ID; account_id: ID | null }>(
    `update account_import_queue set status = 'pending', locked_at = null, attempts = greatest(attempts - 1, 0)
      where status = 'importing' returning id, account_id`,
  )
  for (const r of rows) await dropLeftoverAccount(r.account_id)
  return rows.length
}

const masked = (digits: string) => `+${digits.slice(0, 1)} ${digits.slice(1, 2)}•• ••• •• ${digits.slice(-2)}`

/** Online node with the lowest fill ratio that still has room; null when every node is full or offline. */
async function pickNode() {
  const nodes = await q<{ id: string; assigned: number; max: number }>(
    `select n.id, n.max_accounts as max, (select count(*)::int from telegram_accounts a where a.node_id = n.id) as assigned
       from worker_nodes n
      where n.last_seen_at > now() - interval '45 seconds' and n.public_ip is not null and n.socks_port is not null and n.socks_password_encrypted is not null`,
  )
  return planDistribution(nodes, ['next']).get('next') ?? null
}

async function claim() {
  return q1<QueueRow>(
    `update account_import_queue set status = 'importing', locked_at = now(), attempts = attempts + 1
      where id = (select id from account_import_queue
                   where status = 'pending' or (status = 'importing' and locked_at < now() - interval '10 minutes')
                   order by created_at for update skip locked limit 1)
      returning id, source, display_name, phone, telegram_user_id, api_id, api_hash_encrypted, session_encrypted, alt_session_encrypted, attempts, account_id`,
  )
}

async function settle(id: ID, status: 'done' | 'failed' | 'skipped' | 'pending', fields: { error?: string | null; accountId?: ID | null; nodeId?: string | null } = {}) {
  await q(
    `update account_import_queue set status = $2, error = $3, account_id = coalesce($4, account_id), node_id = coalesce($5, node_id), locked_at = null,
       done_at = case when $2 in ('done', 'failed', 'skipped') then now() else null end
     where id = $1`,
    [id, status, fields.error ?? null, fields.accountId ?? null, fields.nodeId ?? null],
  )
}

/**
 * The account row is created already pinned to the node, so the very first connection to Telegram goes out through the
 * node's IP and the session never appears from the primary server's address.
 */
async function importOne(row: QueueRow, nodeId: string) {
  await dropLeftoverAccount(row.account_id)
  const digits = row.phone?.replace(/\D/g, '') ?? ''
  const phone = digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null
  if (row.telegram_user_id && (await q1('select id from telegram_accounts where telegram_id = $1', [row.telegram_user_id]))) {
    return settle(row.id, 'skipped', { error: 'Аккаунт уже есть в панели' })
  }
  if (phone && (await q1('select id from telegram_accounts where phone = $1', [phone]))) {
    return settle(row.id, 'skipped', { error: 'Аккаунт с этим номером уже есть в панели' })
  }
  const created = await q1<{ id: ID }>(
    `insert into telegram_accounts (display_name, phone, phone_masked, status, api_id, api_hash_encrypted, node_id, role)
     values ($1, $2, $3, 'connecting', $4, $5, $6, 'universal') returning id`,
    [row.display_name, phone ?? `import-${randomUUID()}`, phone ? masked(digits) : 'по сессии', row.api_id, row.api_hash_encrypted, nodeId],
  )
  const accountId = created!.id
  await q('update account_import_queue set account_id = $2 where id = $1', [row.id, accountId])
  const sessions = [row.session_encrypted, row.alt_session_encrypted].filter((s): s is string => !!s)
  let lastErr: unknown = null
  for (const encrypted of sessions) {
    try {
      await importSessionString(accountId, decryptSession(encrypted), { timeoutMs: 3 * 60_000 })
      await logEvent({ level: 'info', type: 'settings_changed', accountId, summary: `Аккаунт «${row.display_name}» перенесён из таблицы (${row.source}) на ноду ${nodeId}` })
      return settle(row.id, 'done', { accountId, nodeId })
    } catch (err) {
      lastErr = err
      if ((err as { duplicate?: boolean }).duplicate) break
      const code = telegramErrorCode(err)
      // Only a revoked key is worth retrying with the restored session; network trouble would fail it the same way.
      if (!code || !REVOKED.has(code)) break
    }
  }
  await q('delete from telegram_accounts where id = $1', [accountId]).catch(() => {})
  if ((lastErr as { duplicate?: boolean }).duplicate) return settle(row.id, 'skipped', { error: 'Этот Telegram-аккаунт уже есть в панели' })
  const code = telegramErrorCode(lastErr)
  if (code && REVOKED.has(code)) return settle(row.id, 'failed', { error: `Сессия недействительна или отозвана (${code})` })
  // Network or proxy trouble: back to the queue for a couple more tries.
  if (row.attempts < 3) return settle(row.id, 'pending', { error: errorText(lastErr) })
  return settle(row.id, 'failed', { error: errorText(lastErr) })
}

/** Moves one queued account per pacing interval, so hundreds of sessions arrive over hours rather than in a burst. */
export async function runAccountImport() {
  const due = await q1<{ ok: boolean; interval_minutes: number }>(
    `select (enabled and next_run_at <= now()) as ok, interval_minutes from account_import_pacing where id = 1`,
  ).catch(() => null)
  if (!due?.ok) return { imported: 0 }
  const nodeId = await pickNode()
  if (!nodeId) return { imported: 0, error: 'Нет работающей ноды со свободным местом' }
  const row = await claim()
  if (!row) return { imported: 0 }
  // ±40 % jitter keeps the arrivals from forming a visible rhythm.
  await q(`update account_import_pacing set next_run_at = now() + make_interval(secs => $1) where id = 1`, [Math.round(due.interval_minutes * 60 * (0.6 + Math.random() * 0.8))])
  try {
    await importOne(row, nodeId)
  } catch (err) {
    await settle(row.id, row.attempts < 3 ? 'pending' : 'failed', { error: errorText(err) })
    return { imported: 0, error: errorText(err) }
  }
  return { imported: 1 }
}
