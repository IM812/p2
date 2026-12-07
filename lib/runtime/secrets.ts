import { q } from '../server/db'
import { decryptSession as decrypt, encryptSession as encrypt } from './crypto'

export type SecretKey = 'telegram_api_id' | 'telegram_api_hash' | 'ai_api_key' | 'bot_token' | 'lolz_token' | 'tgstat_token'

const ENV_FALLBACK: Record<SecretKey, string> = {
  telegram_api_id: 'TELEGRAM_API_ID',
  telegram_api_hash: 'TELEGRAM_API_HASH',
  ai_api_key: 'AI_API_KEY',
  bot_token: 'TELEGRAM_BOT_TOKEN',
  lolz_token: 'LOLZ_API_TOKEN',
  tgstat_token: 'TGSTAT_TOKEN',
}

let cache: { at: number; values: Map<SecretKey, string> } | null = null
const CACHE_MS = 15_000

async function loadAll() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.values
  const rows = await q<{ key: SecretKey; value_encrypted: string }>('select key, value_encrypted from integration_secrets')
  const values = new Map<SecretKey, string>()
  for (const r of rows) {
    try {
      values.set(r.key, decrypt(r.value_encrypted))
    } catch (err) {
      console.error(`[secrets] cannot decrypt ${r.key}: SESSION_ENCRYPTION_KEY changed?`, err instanceof Error ? err.message : err)
    }
  }
  cache = { at: Date.now(), values }
  return values
}

/** Panel value wins; the environment variable is the fallback so a VPS deployment can keep using env files. */
export async function getSecret(key: SecretKey): Promise<{ value: string; source: 'panel' | 'env' } | null> {
  const fromDb = (await loadAll()).get(key)
  if (fromDb) return { value: fromDb, source: 'panel' }
  const fromEnv = process.env[ENV_FALLBACK[key]]?.trim()
  return fromEnv ? { value: fromEnv, source: 'env' } : null
}

export async function setSecret(key: SecretKey, value: string | null) {
  if (value === null || value === '') {
    await q('delete from integration_secrets where key = $1', [key])
  } else {
    await q(
      `insert into integration_secrets (key, value_encrypted) values ($1, $2)
       on conflict (key) do update set value_encrypted = excluded.value_encrypted, updated_at = now()`,
      [key, encrypt(value)],
    )
  }
  cache = null
}

export function mask(value: string) {
  if (value.length <= 8) return '•'.repeat(value.length)
  return `${value.slice(0, 4)}…${value.slice(-4)}`
}

export type TelegramCredentials = { apiId: number; apiHash: string; source: 'account' | 'panel' | 'env' | 'builtin' }

/**
 * Public application of the official Telegram Desktop client. Used when neither the account nor Settings has its own
 * API, so accounts work without my.telegram.org (which refuses app creation from many IPs). The client then presents
 * itself as Telegram Desktop (see tg-client) so the login looks like a regular desktop session.
 */
export const BUILTIN_TELEGRAM_CREDENTIALS: TelegramCredentials = { apiId: 2040, apiHash: 'b18441a1ff607e10a989891a5462e627', source: 'builtin' }

export const TELEGRAM_API_MISSING = 'Код не запрошен: введите API ID и API Hash аккаунта (my.telegram.org) в форме выше'

/** The account's own application wins; otherwise the shared values from Settings or env. */
export async function accountCredentials(accountId: string): Promise<TelegramCredentials | null> {
  const row = (await q<{ api_id: number | null; api_hash_encrypted: string | null }>('select api_id, api_hash_encrypted from telegram_accounts where id = $1', [accountId]))[0]
  if (row?.api_id && row.api_hash_encrypted) {
    try {
      return { apiId: row.api_id, apiHash: decrypt(row.api_hash_encrypted), source: 'account' }
    } catch (err) {
      console.error('[secrets] cannot decrypt account api_hash: SESSION_ENCRYPTION_KEY changed?', err instanceof Error ? err.message : err)
      // Sealed under a previous key and unrecoverable: drop it so the panel asks for the API again instead of looping.
      await q('update telegram_accounts set api_hash_encrypted = null where id = $1 and api_hash_encrypted = $2', [accountId, row.api_hash_encrypted])
    }
  }
  return (await telegramCredentials()) ?? BUILTIN_TELEGRAM_CREDENTIALS
}

/** Always true: the built-in Telegram Desktop application covers accounts without their own API. */
export async function telegramConfiguredAnywhere() {
  return true
}

export async function telegramCredentials(): Promise<(TelegramCredentials & { source: 'panel' | 'env' }) | null> {
  const [id, hash] = await Promise.all([getSecret('telegram_api_id'), getSecret('telegram_api_hash')])
  const apiId = Number(id?.value)
  if (!Number.isInteger(apiId) || apiId <= 0 || !hash?.value) return null
  return { apiId, apiHash: hash.value, source: id!.source === 'panel' || hash.source === 'panel' ? ('panel' as const) : ('env' as const) }
}
