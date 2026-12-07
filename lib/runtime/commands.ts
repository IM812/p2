import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { errorText, logEvent } from './events'
import { checkPassword, logout, resendCode, sendCode, signIn } from './tg-auth'
import { reconcileAccount } from './tg-catalog'
import { joinChat, leaveAll, leaveChat, syncChats } from './tg-chats'
import type { ClientProvider } from './tg-client'
import { fetchServiceMessages } from './tg-service-messages'
import { checkSpamBot, runChatSearch } from './tg-tools'

export interface WorkerCommand {
  id: ID
  type: string
  account_id: ID | null
  payload: Record<string, string>
}

export interface CommandHooks {
  /** Live worker: reload settings and reconnect accounts. */
  onReload?: () => Promise<void>
  /** Live worker: drop the live connection after logout. */
  onLogout?: (accountId: ID) => Promise<void>
}

export async function runCommand(cmd: WorkerCommand, clients: ClientProvider, hooks: CommandHooks = {}) {
  const accountId = cmd.account_id
  const withClient = async (fn: (c: Awaited<ReturnType<ClientProvider>>['client']) => Promise<unknown>) => {
    const h = await clients(accountId!)
    try {
      await fn(h.client)
    } finally {
      await h.release()
    }
  }
  switch (cmd.type) {
    case 'send_code':
      if (accountId) await sendCode(accountId)
      return
    case 'resend_code':
      if (accountId) await resendCode(accountId)
      return
    case 'sign_in':
      if (accountId) await signIn(accountId, cmd.payload.code ?? '')
      return
    case 'check_password':
      if (accountId) await checkPassword(accountId, cmd.payload.password ?? '')
      return
    case 'sync_chats':
      if (accountId) await withClient((c) => syncChats(c, accountId))
      return
    case 'join_chat':
      if (accountId) await withClient((c) => joinChat(c, accountId, cmd.payload.link ?? ''))
      return
    case 'leave_chat':
      if (accountId) await withClient((c) => leaveChat(c, accountId, cmd.payload.chatId ?? ''))
      return
    case 'leave_all':
      if (accountId) await withClient((c) => leaveAll(c, accountId))
      return
    case 'fetch_service_messages':
      if (accountId) await withClient((c) => fetchServiceMessages(c, accountId))
      return
    case 'check_spambot':
      if (accountId) await withClient((c) => checkSpamBot(c, accountId))
      return
    case 'search_chats':
      if (accountId && cmd.payload.searchId) await withClient((c) => runChatSearch(c, cmd.payload.searchId))
      return
    case 'reconcile_chats': {
      if (!accountId) return
      const settings = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))!.data
      await withClient(async (c) => {
        const r = await reconcileAccount(c, accountId, { syncDialogs: true, settings, deadline: Date.now() + 30_000 })
        await logEvent({
          level: r.kicked || r.failed || r.extra ? 'warning' : 'info',
          type: 'settings_changed',
          accountId,
          summary: `Сверка с каталогом: вступил ${r.joined}, исключён из ${r.kicked}, новых лишних ${r.extra}${r.left ? ` (вышел из ${r.left})` : ''}, ошибок ${r.failed}`,
        })
      })
      return
    }
    case 'logout': {
      if (!accountId) return
      const h = await clients(accountId).catch(() => null)
      await logout(h?.client ?? null, accountId)
      await h?.release().catch(() => {})
      await hooks.onLogout?.(accountId)
      return
    }
    case 'reload':
      await hooks.onReload?.()
      return
  }
}

/** Bulk cleanups run for minutes per account, so they get their own parallel loop and never hold up login codes or joins. */
const BULK_TYPES = `('leave_all')`

export async function claimCommand() {
  return q1<WorkerCommand>(
    `update worker_commands set status = 'running'
     where id = (select id from worker_commands where status = 'pending' and type not in ${BULK_TYPES} order by created_at for update skip locked limit 1)
     returning id, type, account_id, payload`,
  )
}

export async function claimBulkCommand() {
  return q1<WorkerCommand>(
    `update worker_commands set status = 'running'
     where id = (select id from worker_commands where status = 'pending' and type in ${BULK_TYPES} order by created_at for update skip locked limit 1)
     returning id, type, account_id, payload`,
  )
}

export async function finishCommand(cmd: WorkerCommand, err: unknown | null) {
  // Payload is wiped so login codes and 2FA passwords never stay in the database.
  if (err === null) {
    await q(`update worker_commands set status = 'done', payload = '{}'::jsonb, processed_at = now() where id = $1`, [cmd.id])
    return
  }
  await q(`update worker_commands set status = 'failed', payload = '{}'::jsonb, error = $2, processed_at = now() where id = $1`, [cmd.id, errorText(err)])
  await logEvent({ level: 'error', type: 'telegram_api_error', accountId: cmd.account_id, summary: `Команда «${COMMAND_LABELS[cmd.type] ?? cmd.type}» не выполнена: ${errorText(err)}` })
}

const COMMAND_LABELS: Record<string, string> = {
  sync_chats: 'обновить чаты',
  join_chat: 'вступить в чат',
  leave_chat: 'выйти из чата',
  leave_all: 'очистить аккаунт',
  reconcile_chats: 'сверить с каталогом',
  logout: 'выход',
  fetch_service_messages: 'получить код от Telegram',
  check_spambot: 'проверить через @SpamBot',
  search_chats: 'найти чаты',
}

/** Runs pending commands until the queue is empty or the deadline passes. */
export async function drainCommands(clients: ClientProvider, deadline: number, hooks: CommandHooks = {}) {
  let n = 0
  while (Date.now() < deadline) {
    const cmd = await claimCommand()
    if (!cmd) break
    try {
      await runCommand(cmd, clients, hooks)
      await finishCommand(cmd, null)
    } catch (err) {
      await finishCommand(cmd, err)
    }
    n++
  }
  return n
}
