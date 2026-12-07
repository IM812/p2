import bigInt from 'big-integer'
// Root imports only: bundlers may load deep paths (telegram/sessions) as a second module copy, which breaks
// GramJS's `instanceof Session` check ("Only StringSession and StoreSessions are supported").
import { Api, Logger, TelegramClient, sessions } from 'telegram'

const { StringSession } = sessions
type StringSession = InstanceType<typeof sessions.StringSession>
import { q, q1 } from '../server/db'
import { ProxyParseError, parseProxyUrl, proxyKey, toGramProxy, type ParsedProxy } from '../telegram-proxy'
import type { ID } from '../types'
import { decryptSession, encryptSession } from './crypto'
import { errorText, logEvent, telegramErrorCode } from './events'
import { accountCredentials, TELEGRAM_API_MISSING } from './secrets'
import { accountProxy } from './tg-route'

export const REVOKED = new Set(['AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN', 'AUTH_KEY_DUPLICATED', 'SESSION_EXPIRED'])

/**
 * Account proxy wins over TELEGRAM_PROXY. When either is configured but invalid we refuse to connect rather than
 * silently going direct — exposing the server IP is exactly what the proxy is meant to prevent.
 */
export function resolveProxy(accountProxyUrl: string | null): ParsedProxy | null {
  const raw = accountProxyUrl?.trim() || process.env.TELEGRAM_PROXY?.trim() || ''
  if (!raw) return null
  const source = accountProxyUrl?.trim() ? 'прокси аккаунта' : 'TELEGRAM_PROXY'
  try {
    return parseProxyUrl(raw)
  } catch (err) {
    throw new Error(`Некорректный ${source}: ${err instanceof ProxyParseError ? err.message : errorText(err)}`)
  }
}

/** Invalid config yields a unique key, forcing a reconnect attempt that then reports the concrete error. */
export function safeProxyKey(accountProxyUrl: string | null) {
  try {
    return proxyKey(resolveProxy(accountProxyUrl))
  } catch {
    return 'invalid'
  }
}

export async function createClient(accountId: ID, proxy: ParsedProxy | null, session = '', opts: { autoReconnect?: boolean } = {}) {
  const creds = await accountCredentials(accountId)
  if (!creds) throw Object.assign(new Error(TELEGRAM_API_MISSING), { configMissing: true })
  const builtin = creds.source === 'builtin'
  const client = new TelegramClient(new StringSession(session), creds.apiId, creds.apiHash, {
    connectionRetries: 3,
    autoReconnect: opts.autoReconnect ?? false,
    // GramJS defaults ("Unknown" device) look like automation to Telegram's anti-spam and make code delivery less likely.
    // With the Telegram Desktop application the device must look like Telegram Desktop too.
    ...(builtin
      ? { deviceModel: 'Desktop', systemVersion: 'Windows 10', appVersion: '5.6.3 x64', langCode: 'ru', systemLangCode: 'ru-RU' }
      : { deviceModel: 'Parser Control Center', systemVersion: 'Linux', appVersion: '1.0.0', langCode: 'ru', systemLangCode: 'ru' }),
    floodSleepThreshold: 10,
    baseLogger: new Logger('warn' as ConstructorParameters<typeof Logger>[0]),
    // GramJS picks the MTProxy transport automatically when `MTProxy: true` is set.
    ...(proxy ? { proxy: toGramProxy(proxy) } : {}),
    // MTProxy carries plain TCP; SOCKS also needs TCP rather than WebSocket.
    ...(proxy ? { useWSS: false } : {}),
  })
  // GramJS always sends an empty langPack; Telegram Desktop sends "tdesktop".
  const init = (client as unknown as { _initRequest?: { langPack?: string } })._initRequest
  if (builtin && init) init.langPack = 'tdesktop'
  return client
}

export const saveSession = (client: TelegramClient) => encryptSession((client.session as StringSession).save())

/** Live client (VPS worker) or a short-lived one opened from the stored session (serverless). */
export type ClientProvider = (accountId: ID) => Promise<{ client: TelegramClient; release: () => Promise<void> }>

export const ephemeralClients: ClientProvider = async (accountId) => {
  const acc = await q1<{ session_encrypted: string | null; status: string }>('select session_encrypted, status from telegram_accounts where id = $1', [accountId])
  if (!acc?.session_encrypted) throw new Error('Аккаунт не авторизован в Telegram')
  // An unregistered node is not a connection error of the account: it must not flip the account to "error".
  const proxy = await accountProxy(accountId)
  const client = await createClient(accountId, proxy, await decryptStoredSession(accountId, acc.session_encrypted))
  try {
    await client.connect()
    if (!(await client.checkAuthorization())) throw Object.assign(new Error('Сессия не авторизована'), { errorMessage: 'AUTH_KEY_UNREGISTERED' })
  } catch (err) {
    await client.destroy().catch(() => {})
    await handleConnectionError(accountId, err)
    throw err
  }
  return {
    client,
    release: async () => {
      // Auth keys may be re-issued after a DC migration; keep the stored session current.
      await q('update telegram_accounts set session_encrypted = $2 where id = $1 and session_encrypted is not null', [accountId, saveSession(client)]).catch(() => {})
      await client.destroy().catch(() => {})
    },
  }
}

export const UNDECRYPTABLE_SESSION =
  'Сессия зашифрована другим SESSION_ENCRYPTION_KEY и не читается. Войдите в аккаунт заново (и при необходимости заново укажите API Hash).'

/**
 * A session sealed under a previous SESSION_ENCRYPTION_KEY can never be read again. Without this the account stays
 * "active" while every tick silently fails, so it is moved to auth_required; its chats and categories are kept.
 */
async function decryptStoredSession(accountId: ID, payload: string) {
  try {
    return decryptSession(payload)
  } catch {
    await q(`update telegram_accounts set session_encrypted = null, status = 'auth_required', last_error = $2, updated_at = now() where id = $1`, [
      accountId,
      UNDECRYPTABLE_SESSION,
    ])
    await logEvent({ level: 'error', type: 'account_disconnected', accountId, summary: UNDECRYPTABLE_SESSION })
    throw new Error(UNDECRYPTABLE_SESSION)
  }
}

export async function handleConnectionError(accountId: ID, err: unknown) {
  const code = telegramErrorCode(err)
  if (code && REVOKED.has(code)) {
    await q(`update telegram_accounts set session_encrypted = null, status = 'auth_required', last_error = $2, updated_at = now() where id = $1`, [
      accountId,
      `Сессия Telegram недействительна (${code}). Требуется повторная авторизация.`,
    ])
    await q(`update telegram_chats set status = 'stopped', updated_at = now() where account_id = $1 and status = 'active'`, [accountId])
    await logEvent({ level: 'error', type: 'account_disconnected', accountId, summary: `Сессия отозвана Telegram (${code})` })
    return
  }
  await q(`update telegram_accounts set status = 'error', last_error = $2, updated_at = now() where id = $1`, [accountId, `Ошибка подключения: ${errorText(err)}`])
  await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: `Ошибка подключения к Telegram: ${errorText(err)}`, details: { code } })
}

// ───────────── Peers without an entity cache ─────────────

/** Marked ids: -100… = channel/supergroup, -… = basic group, positive = user. */
export function inputPeerFor(chat: { telegram_id: string; access_hash: string | null }): Api.TypeInputPeer {
  const id = chat.telegram_id
  if (id.startsWith('-100')) {
    return new Api.InputPeerChannel({ channelId: bigInt(id.slice(4)), accessHash: bigInt(chat.access_hash ?? '0') })
  }
  if (id.startsWith('-')) return new Api.InputPeerChat({ chatId: bigInt(id.slice(1)) })
  return new Api.InputPeerUser({ userId: bigInt(id), accessHash: bigInt(chat.access_hash ?? '0') })
}

export function inputChannelFor(chat: { telegram_id: string; access_hash: string | null }) {
  return new Api.InputChannel({ channelId: bigInt(chat.telegram_id.slice(4)), accessHash: bigInt(chat.access_hash ?? '0') })
}

export function describeEntity(entity: unknown): { type: 'group' | 'supergroup' | 'channel'; username: string | null; accessHash: string | null; title: string } | null {
  if (entity instanceof Api.Channel) {
    return { type: entity.megagroup ? 'supergroup' : 'channel', username: entity.username ?? null, accessHash: entity.accessHash?.toString() ?? null, title: entity.title }
  }
  if (entity instanceof Api.Chat) {
    if (entity.deactivated || entity.left) return null
    return { type: 'group', username: null, accessHash: null, title: entity.title }
  }
  return null
}
