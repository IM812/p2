import { Api, password as srp, type TelegramClient } from 'telegram'
import { q, q1 } from '../server/db'
import { describeProxy, type ParsedProxy } from '../telegram-proxy'
import type { ID } from '../types'
import { decryptSession } from './crypto'
import { errorText, floodWaitSeconds, logEvent, setAccountState, telegramErrorCode } from './events'
import { accountCredentials, TELEGRAM_API_MISSING } from './secrets'
import { syncChats } from './tg-chats'
import { createClient, saveSession } from './tg-client'
import { accountProxy } from './tg-route'
import { CODE_TYPE_LABEL, describeNextType, describeSentCodeType } from './tg-code-type'

const AUTH_TTL_MS = 10 * 60_000
const EXPIRED = 'Сессия входа истекла. Запросите код повторно.'
const EMAIL_SETUP =
  'Telegram не отправит код этому приложению, пока к аккаунту не привязан email для входа. Откройте Telegram на телефоне → Настройки → Конфиденциальность → Email для входа, добавьте email и запросите код заново.'

/**
 * Login is stateless: the half-authorized MTProto session (auth key + DC) and phone_code_hash are stored encrypted in
 * the database, so each step can run in a different serverless invocation or after a worker restart.
 */
export async function sendCode(accountId: ID) {
  const acc = await q1<{ phone: string; proxy_url: string | null }>('select phone, proxy_url from telegram_accounts where id = $1', [accountId])
  if (!acc) return
  let client: TelegramClient | null = null
  let proxy: ParsedProxy | null = null
  try {
    const creds = await accountCredentials(accountId)
    if (!creds) throw Object.assign(new Error(TELEGRAM_API_MISSING), { configMissing: true })
    proxy = await accountProxy(accountId)
    client = await createClient(accountId, proxy)
    await client.connect()
    // Called directly instead of client.sendCode(): GramJS drops the delivery type, and without it the panel
    // cannot tell the user whether to look in the Telegram app, SMS or email.
    const sent = await invokeSendCode(client, acc.phone, creds)
    const info = await storeSentCode(accountId, client, sent)
    const via = info.type === 'email' && info.hint ? `на email ${info.hint}` : CODE_TYPE_LABEL[info.type]
    await logEvent({
      level: info.type === 'email_setup_required' || info.type === 'unknown' ? 'warning' : 'info',
      type: 'account_connected',
      accountId,
      summary: `Код подтверждения отправлен ${via}${proxy ? ` (через ${describeProxy(proxy)})` : ''}`,
      details: { codeType: info.type, nextType: describeNextType(sent.nextType) },
    })
  } catch (err) {
    const message = sendErrorMessage(err, proxy)
    const code = telegramErrorCode(err)
    await clearPending(accountId)
    await setAccountState(accountId, 'auth_required', message)
    await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: message, details: { code } })
  } finally {
    await client?.destroy().catch(() => {})
  }
}

async function invokeSendCode(client: TelegramClient, phone: string, creds: { apiId: number; apiHash: string }) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await client.invoke(new Api.auth.SendCode({ phoneNumber: phone, apiId: creds.apiId, apiHash: creds.apiHash, settings: new Api.CodeSettings({}) }))
      if (r instanceof Api.auth.SentCodeSuccess) throw new Error('Telegram авторизовал сессию без кода — запросите код повторно')
      if (!(r instanceof Api.auth.SentCode)) throw new Error('Telegram вернул неожиданный ответ на запрос кода')
      return r
    } catch (err) {
      if (telegramErrorCode(err) === 'AUTH_RESTART' && attempt < 2) continue
      throw err
    }
  }
}

async function storeSentCode(accountId: ID, client: TelegramClient, sent: Api.auth.SentCode) {
  const info = describeSentCodeType(sent.type)
  const next = describeNextType(sent.nextType)
  const setupEmail = info.type === 'email_setup_required'
  await q(
    `update telegram_accounts set auth_session_encrypted = $2, auth_phone_code_hash = $3, auth_started_at = now(),
       auth_code_type = $4, auth_code_next_type = $5, auth_code_length = $6, auth_code_hint = $7,
       auth_code_resend_at = case when $8::int is null then null else now() + make_interval(secs => $8::int) end,
       status = 'code_required', last_error = $9, updated_at = now() where id = $1`,
    [accountId, saveSession(client), sent.phoneCodeHash, info.type, next, info.length, info.hint, next ? (sent.timeout ?? 0) : null, setupEmail ? EMAIL_SETUP : null],
  )
  return info
}

function sendErrorMessage(err: unknown, proxy: ParsedProxy | null) {
  const code = telegramErrorCode(err)
  if ((err as { configMissing?: boolean }).configMissing) return TELEGRAM_API_MISSING
  if (code === 'PHONE_NUMBER_INVALID') return 'Telegram не принял номер телефона'
  if (code === 'PHONE_NUMBER_BANNED') return 'Номер заблокирован в Telegram'
  if (code === 'PHONE_NUMBER_FLOOD') return 'Telegram временно ограничил запросы кода для этого номера. Попробуйте позже.'
  if (code === 'API_ID_INVALID' || code === 'API_ID_PUBLISHED_FLOOD') return 'Telegram отклонил API ID / API Hash. Проверьте значения на my.telegram.org'
  if (code === 'SEND_CODE_UNAVAILABLE') return 'Telegram исчерпал способы отправки кода. Подождите и запросите код заново.'
  const wait = floodWaitSeconds(err)
  if (wait !== null) return `Telegram временно запретил запрашивать код для этого номера: слишком много попыток. ${floodWaitText(wait)}`
  return `Не удалось отправить код${proxy && !code ? ` через ${describeProxy(proxy)}` : ''}: ${errorText(err)}`
}

function floodWaitText(seconds: number) {
  const h = Math.floor(seconds / 3600)
  const m = Math.ceil((seconds % 3600) / 60)
  const duration = h > 0 ? `${h} ч${m > 0 ? ` ${m} мин` : ''}` : seconds >= 60 ? `${Math.ceil(seconds / 60)} мин` : `${seconds} с`
  const until = new Date(Date.now() + seconds * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' })
  return `Повторите через ${duration} (после ${until} МСК). Не запрашивайте код раньше — ожидание может увеличиться.`
}

/** auth.resendCode switches delivery to the next channel (usually SMS or a call) without restarting the login. */
export async function resendCode(accountId: ID) {
  let p: Awaited<ReturnType<typeof loadPending>> = null
  try {
    p = await loadPending(accountId)
    if (!p) {
      await clearPending(accountId)
      await sendCode(accountId)
      return
    }
    const r = await p.client.invoke(new Api.auth.ResendCode({ phoneNumber: p.phone, phoneCodeHash: p.phoneCodeHash }))
    if (!(r instanceof Api.auth.SentCode)) throw new Error('Telegram вернул неожиданный ответ на повторную отправку')
    const info = await storeSentCode(accountId, p.client, r)
    await logEvent({ level: 'info', type: 'account_connected', accountId, summary: `Код отправлен повторно ${info.type === 'email' && info.hint ? `на email ${info.hint}` : CODE_TYPE_LABEL[info.type]}`, details: { codeType: info.type } })
  } catch (err) {
    const code = telegramErrorCode(err)
    if (code === 'SEND_CODE_UNAVAILABLE' || code === 'PHONE_CODE_EXPIRED' || code === 'PHONE_CODE_HASH_EMPTY') {
      // No more channels for this login attempt — a fresh auth.sendCode starts the sequence again.
      await p?.client.destroy().catch(() => {})
      p = null
      await clearPending(accountId)
      await sendCode(accountId)
      return
    }
    const message = sendErrorMessage(err, null)
    if (floodWaitSeconds(err) !== null) {
      await setAccountState(accountId, 'code_required', message)
    } else {
      await clearPending(accountId)
      await setAccountState(accountId, 'auth_required', message)
    }
    await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: message, details: { code } })
  } finally {
    await p?.client.destroy().catch(() => {})
  }
}

async function loadPending(accountId: ID) {
  const row = await q1<{ phone: string; proxy_url: string | null; auth_session_encrypted: string | null; auth_phone_code_hash: string | null; auth_started_at: Date | null; auth_code_type: string | null }>(
    'select phone, proxy_url, auth_session_encrypted, auth_phone_code_hash, auth_started_at, auth_code_type from telegram_accounts where id = $1',
    [accountId],
  )
  if (!row?.auth_session_encrypted || !row.auth_phone_code_hash || !row.auth_started_at) return null
  if (Date.now() - new Date(row.auth_started_at).getTime() > AUTH_TTL_MS) return null
  const client = await createClient(accountId, await accountProxy(accountId), decryptSession(row.auth_session_encrypted))
  await client.connect()
  return { client, phone: row.phone, phoneCodeHash: row.auth_phone_code_hash, codeType: row.auth_code_type }
}

async function clearPending(accountId: ID) {
  await q(
    `update telegram_accounts set auth_session_encrypted = null, auth_phone_code_hash = null, auth_started_at = null,
       auth_code_type = null, auth_code_next_type = null, auth_code_length = null, auth_code_hint = null, auth_code_resend_at = null
     where id = $1`,
    [accountId],
  )
}

export async function signIn(accountId: ID, phoneCode: string) {
  let p: Awaited<ReturnType<typeof loadPending>> = null
  try {
    p = await loadPending(accountId)
    if (!p) {
      await clearPending(accountId)
      await setAccountState(accountId, 'auth_required', EXPIRED)
      return
    }
    // Email codes go through emailVerification; phoneCode would be rejected as PHONE_CODE_INVALID.
    const result = await p.client.invoke(
      p.codeType === 'email'
        ? new Api.auth.SignIn({ phoneNumber: p.phone, phoneCodeHash: p.phoneCodeHash, emailVerification: new Api.EmailVerificationCode({ code: phoneCode }) })
        : new Api.auth.SignIn({ phoneNumber: p.phone, phoneCodeHash: p.phoneCodeHash, phoneCode }),
    )
    if (result instanceof Api.auth.AuthorizationSignUpRequired) {
      await clearPending(accountId)
      await setAccountState(accountId, 'auth_required', 'Номер не зарегистрирован в Telegram')
      return
    }
    await completeAuth(accountId, p.client)
  } catch (err) {
    const code = telegramErrorCode(err)
    if (code === 'SESSION_PASSWORD_NEEDED') {
      if (p) await q('update telegram_accounts set auth_session_encrypted = $2 where id = $1', [accountId, saveSession(p.client)])
      await setAccountState(accountId, 'password_required', null)
      return
    }
    if (code === 'PHONE_CODE_INVALID' || code === 'CODE_INVALID' || code === 'EMAIL_CODE_INVALID') {
      await setAccountState(accountId, 'code_required', 'Неверный код подтверждения')
      return
    }
    await clearPending(accountId)
    const message = code === 'PHONE_CODE_EXPIRED' ? 'Срок действия кода истёк. Запросите код повторно.' : `Ошибка входа: ${errorText(err)}`
    await setAccountState(accountId, 'auth_required', message)
    await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: message, details: { code } })
  } finally {
    await p?.client.destroy().catch(() => {})
  }
}

export async function checkPassword(accountId: ID, password: string) {
  let p: Awaited<ReturnType<typeof loadPending>> = null
  try {
    p = await loadPending(accountId)
    if (!p) {
      await clearPending(accountId)
      await setAccountState(accountId, 'auth_required', EXPIRED)
      return
    }
    const info = await p.client.invoke(new Api.account.GetPassword())
    const check = await srp.computeCheck(info, password)
    await p.client.invoke(new Api.auth.CheckPassword({ password: check }))
    await completeAuth(accountId, p.client)
  } catch (err) {
    const code = telegramErrorCode(err)
    if (code === 'PASSWORD_HASH_INVALID') {
      await setAccountState(accountId, 'password_required', 'Неверный пароль двухэтапной проверки')
      return
    }
    await clearPending(accountId)
    const message = `Ошибка проверки пароля: ${errorText(err)}`
    await setAccountState(accountId, 'auth_required', message)
    await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: message, details: { code } })
  } finally {
    await p?.client.destroy().catch(() => {})
  }
}

export type QrLoginState =
  | { state: 'waiting'; url: string; expiresAt: string }
  | { state: 'password' }
  | { state: 'done' }
  | { state: 'error'; message: string }

const QR_REFRESH_MARGIN_MS = 4000

/**
 * QR login (auth.exportLoginToken) needs no code delivery, so it works when Telegram silently withholds codes from
 * server IPs. Each call is one short step: it reports success once the phone accepts the token, otherwise it returns
 * the current token and re-exports it shortly before expiry.
 */
export async function qrLoginStep(accountId: ID, restart: boolean, retried = false): Promise<QrLoginState> {
  const acc = await q1<{
    status: string
    proxy_url: string | null
    auth_session_encrypted: string | null
    auth_code_type: string | null
    auth_code_hint: string | null
    auth_code_resend_at: Date | null
    auth_started_at: Date | null
  }>(
    'select status, proxy_url, auth_session_encrypted, auth_code_type, auth_code_hint, auth_code_resend_at, auth_started_at from telegram_accounts where id = $1',
    [accountId],
  )
  if (!acc) return { state: 'error', message: 'Аккаунт не найден' }
  if (acc.status === 'active') return { state: 'done' }
  if (acc.status === 'password_required' && !restart) return { state: 'password' }

  const resume =
    !restart &&
    acc.auth_code_type === 'qr' &&
    !!acc.auth_session_encrypted &&
    !!acc.auth_started_at &&
    Date.now() - new Date(acc.auth_started_at).getTime() < AUTH_TTL_MS

  let client: TelegramClient | null = null
  try {
    const creds = await accountCredentials(accountId)
    if (!creds) return { state: 'error', message: TELEGRAM_API_MISSING }
    client = await createClient(accountId, await accountProxy(accountId), resume ? decryptSession(acc.auth_session_encrypted!) : '')
    await client.connect()

    if (resume) {
      if (await client.checkAuthorization()) {
        await completeAuth(accountId, client)
        return { state: 'done' }
      }
      const expires = acc.auth_code_resend_at ? new Date(acc.auth_code_resend_at).getTime() : 0
      if (acc.auth_code_hint && expires - Date.now() > QR_REFRESH_MARGIN_MS) {
        return { state: 'waiting', url: acc.auth_code_hint, expiresAt: new Date(expires).toISOString() }
      }
    }

    let result = await client.invoke(new Api.auth.ExportLoginToken({ apiId: creds.apiId, apiHash: creds.apiHash, exceptIds: [] }))
    if (result instanceof Api.auth.LoginTokenMigrateTo) {
      // The account lives on another DC: reconnect there and import the accepted token.
      await (client as unknown as { _switchDC(dc: number): Promise<void> })._switchDC(result.dcId)
      result = await client.invoke(new Api.auth.ImportLoginToken({ token: result.token }))
    }
    if (result instanceof Api.auth.LoginTokenSuccess) {
      await completeAuth(accountId, client)
      return { state: 'done' }
    }
    if (!(result instanceof Api.auth.LoginToken)) throw new Error(`Неожиданный ответ Telegram: ${result.className}`)

    const url = `tg://login?token=${Buffer.from(result.token).toString('base64url')}`
    const expiresAt = new Date(result.expires * 1000)
    await q(
      `update telegram_accounts set auth_session_encrypted = $2, auth_phone_code_hash = 'qr', auth_started_at = now(),
         auth_code_type = 'qr', auth_code_next_type = null, auth_code_length = null, auth_code_hint = $3, auth_code_resend_at = $4,
         status = 'auth_required', last_error = null, updated_at = now() where id = $1`,
      [accountId, saveSession(client), url, expiresAt],
    )
    if (!resume) await logEvent({ level: 'info', type: 'account_connected', accountId, summary: 'Начат вход по QR-коду' })
    return { state: 'waiting', url, expiresAt: expiresAt.toISOString() }
  } catch (err) {
    const code = telegramErrorCode(err)
    if (code === 'SESSION_PASSWORD_NEEDED' && client) {
      await q(
        `update telegram_accounts set auth_session_encrypted = $2, auth_phone_code_hash = 'qr', auth_started_at = now(),
           auth_code_type = null, auth_code_hint = null, auth_code_resend_at = null,
           status = 'password_required', last_error = null, updated_at = now() where id = $1`,
        [accountId, saveSession(client)],
      )
      return { state: 'password' }
    }
    if ((code === 'AUTH_TOKEN_EXPIRED' || code === 'AUTH_TOKEN_INVALID' || code === 'AUTH_KEY_UNREGISTERED') && !retried) {
      await client?.destroy().catch(() => {})
      client = null
      return qrLoginStep(accountId, true, true)
    }
    const wait = floodWaitSeconds(err)
    const message = wait !== null ? `Telegram временно ограничил вход для этого аккаунта. ${floodWaitText(wait)}` : `Не удалось получить QR-код: ${errorText(err)}`
    await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: message, details: { code } })
    return { state: 'error', message }
  } finally {
    await client?.destroy().catch(() => {})
  }
}

async function completeAuth(accountId: ID, client: TelegramClient) {
  const me = (await client.getMe()) as Api.User
  await q(
    `update telegram_accounts set telegram_id = $2, username = $3, session_encrypted = $4, status = 'active',
       auth_session_encrypted = null, auth_phone_code_hash = null, auth_started_at = null,
       auth_code_type = null, auth_code_next_type = null, auth_code_length = null, auth_code_hint = null, auth_code_resend_at = null,
       last_error = null, last_activity_at = now(), updated_at = now() where id = $1`,
    [accountId, me.id.toString(), me.username ?? null, saveSession(client)],
  )
  await logEvent({ level: 'info', type: 'account_connected', accountId, summary: `Авторизация выполнена: ${me.username ? `@${me.username}` : me.id.toString()}` })
  try {
    await syncChats(client, accountId)
  } catch (err) {
    await logEvent({ level: 'warning', type: 'telegram_api_error', accountId, summary: `Не удалось загрузить список чатов: ${errorText(err)}` })
  }
}

/** Signs an account in with a ready GramJS/Telethon string session instead of a code. Returns the phone Telegram reports. */
export async function importSessionString(accountId: ID, session: string, opts: { timeoutMs?: number } = {}) {
  const acc = await q1<{ proxy_url: string | null }>('select proxy_url from telegram_accounts where id = $1', [accountId])
  if (!acc) throw new Error('Аккаунт не найден')
  const client = await createClient(accountId, await accountProxy(accountId), session)
  const work = (async () => {
    await client.connect()
    if (!(await client.checkAuthorization())) throw Object.assign(new Error('Сессия не авторизована'), { errorMessage: 'AUTH_KEY_UNREGISTERED' })
    const me = (await client.getMe()) as Api.User
    const taken = await q1<{ id: string }>('select id from telegram_accounts where telegram_id = $1 and id <> $2', [me.id.toString(), accountId])
    if (taken) throw Object.assign(new Error('Этот Telegram-аккаунт уже добавлен'), { duplicate: true })
    await completeAuth(accountId, client)
    return { phone: me.phone ? `+${me.phone}` : null }
  })()
  // GramJS can wait forever on a stalled proxy socket; a deadline keeps one dead connection from freezing the caller.
  let timer: NodeJS.Timeout | undefined
  try {
    if (!opts.timeoutMs) return await work
    work.catch(() => {})
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Telegram не ответил за ${Math.round(opts.timeoutMs! / 1000)} с (зависло соединение через прокси ноды)`)), opts.timeoutMs)
    })
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
    await client.destroy().catch(() => {})
  }
}

export async function expirePendingAuth() {
  await q(
    `update telegram_accounts set auth_session_encrypted = null, auth_phone_code_hash = null, auth_started_at = null,
       auth_code_type = null, auth_code_next_type = null, auth_code_length = null, auth_code_hint = null, auth_code_resend_at = null,
       status = case when status in ('code_required','password_required') then 'auth_required' else status end,
       last_error = case when status in ('code_required','password_required') then $1 else last_error end
     where auth_started_at < now() - interval '10 minutes'`,
    [EXPIRED],
  )
}

export async function logout(client: TelegramClient | null, accountId: ID) {
  try {
    if (client) await client.invoke(new Api.auth.LogOut())
  } catch (err) {
    console.warn('[runtime] logout failed', errorText(err))
  }
  await q(`update telegram_accounts set session_encrypted = null, updated_at = now() where id = $1`, [accountId])
  await logEvent({ level: 'warning', type: 'account_disconnected', accountId, summary: 'Сессия Telegram завершена' })
}
