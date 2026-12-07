import { Pool, type PoolClient, type QueryResultRow } from 'pg'
import { databaseConnection, readDatabaseUrl } from './db-url'
import { applyMigrations } from './migrations'

/** Missing or invalid deployment configuration — shown to the user verbatim. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export function databaseUrl() {
  return readDatabaseUrl()
}

const globalForPool = globalThis as unknown as { __tgPool?: Pool; __tgSchema?: Promise<void> }

export function databaseTls() {
  return databaseConnection()?.tls ?? null
}

export function getPool(): Pool {
  if (globalForPool.__tgPool) return globalForPool.__tgPool
  const conn = databaseConnection()
  if (!conn) {
    throw new ConfigError('База данных не подключена: задайте переменную окружения DATABASE_URL (PostgreSQL) и выполните миграции.')
  }
  const pool = new Pool({
    connectionString: conn.connectionString,
    ssl: conn.ssl,
    max: Number(process.env.DATABASE_POOL_MAX ?? 5),
    // The managed database's balancer stalls a large share of TLS handshakes forever (measured: ~1 in 3), while a good
    // one takes ~300 ms. So connections are kept open instead of being reopened every 30 s, and a stalled handshake is
    // cut after 3 s and retried by connectWithRetry instead of blocking the query for 10 s.
    min: Number(process.env.DATABASE_POOL_MIN ?? 2),
    idleTimeoutMillis: 10 * 60_000,
    connectionTimeoutMillis: Number(process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 3_000),
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    application_name: process.env.DATABASE_APP_NAME ?? 'tg-panel',
    // Server-side guards so a stuck query or an abandoned transaction cannot hold locks and pool slots forever.
    statement_timeout: Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 60_000),
    idle_in_transaction_session_timeout: 60_000,
  })
  console.log(`[db] TLS: ${conn.tls.detail}`)
  pool.on('error', (err) => console.error('[db] idle client error', err.message))
  globalForPool.__tgPool = pool
  return pool
}

/**
 * Deployments have no build-time migration step, so each process brings the schema up to date before its first
 * query. Runs once per process; a failure is retried on the next request instead of being cached.
 */
export function ensureSchema(): Promise<void> {
  if (process.env.DATABASE_AUTO_MIGRATE === 'off') return Promise.resolve()
  globalForPool.__tgSchema ??= (async () => {
    const client = await connectWithRetry()
    try {
      const applied = await applyMigrations(client, (line) => console.log(`[db] ${line}`))
      if (applied.length) console.log(`[db] schema updated: ${applied.join(', ')}`)
    } finally {
      client.release()
    }
  })().catch((err) => {
    globalForPool.__tgSchema = undefined
    if (err instanceof ConfigError) throw err
    const translated = translateDbError(err)
    if (translated !== err) throw translated
    throw new ConfigError(`Не удалось обновить схему базы данных: ${err instanceof Error ? err.message : String(err)}`)
  })
  return globalForPool.__tgSchema
}

export type Queryable = Pick<PoolClient, 'query'>

const SLOW_QUERY_MS = Number(process.env.DATABASE_SLOW_QUERY_MS ?? 2000)

/** Short, single-line SQL for logs; parameters are never printed (they can hold sessions and message texts). */
const sqlPreview = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160)

/**
 * Nodes reach the shared database over the internet, so every failed query there is logged with its timing; on other
 * hosts only failures that mean the database itself is in trouble, so expected errors handled by callers stay quiet.
 * Slow queries are logged everywhere.
 */
function logQuery(text: string, ms: number, err?: unknown) {
  const node = process.env.NODE_ID?.trim()
  const tag = node ? `[db] [node:${node}]` : '[db]'
  if (err) {
    const e = err as { code?: string; message?: string }
    // 08 connection, 53 resources, 57 operator intervention (timeouts), 58/XX system; E* — Node socket errors.
    const serious = !!node || err instanceof ConfigError || /^(08|53|57|58|XX)/.test(e.code ?? '') || /^E[A-Z]+$/.test(e.code ?? '')
    if (serious) console.error(`${tag} query failed after ${ms} ms: ${e.code ?? ''} ${e.message ?? String(err)} | ${sqlPreview(text)}`)
  } else if (ms >= SLOW_QUERY_MS) {
    console.warn(`${tag} slow query ${ms} ms | ${sqlPreview(text)}`)
  }
}

const CONNECT_ATTEMPTS = 5

/**
 * The managed database sometimes drops a share of new connections during the handshake. Only acquiring the
 * connection is retried: no SQL has been sent yet, so a write can never run twice.
 */
async function connectWithRetry(): Promise<PoolClient> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getPool().connect()
    } catch (err) {
      if (attempt >= CONNECT_ATTEMPTS) throw err
      console.warn(`[db] connect failed (attempt ${attempt}/${CONNECT_ATTEMPTS}), retrying: ${err instanceof Error ? err.message : String(err)}`)
      await new Promise((resolve) => setTimeout(resolve, attempt * 300))
    }
  }
}

export async function q<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = [], client?: Queryable) {
  if (!client) await ensureSchema()
  const t0 = Date.now()
  try {
    if (client) return logged(await client.query<T>(text, params), text, t0)
    const own = await connectWithRetry()
    try {
      return logged(await own.query<T>(text, params), text, t0)
    } finally {
      own.release()
    }
  } catch (err) {
    logQuery(text, Date.now() - t0, err)
    throw translateDbError(err)
  }
}

function logged<T extends QueryResultRow>(res: { rows: T[] }, text: string, t0: number) {
  logQuery(text, Date.now() - t0)
  return res.rows
}

export async function q1<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = [], client?: Queryable) {
  const rows = await q<T>(text, params, client)
  return rows[0] ?? null
}

export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema()
  const client = await connectWithRetry().catch((err) => {
    throw translateDbError(err)
  })
  try {
    await client.query('begin')
    const result = await fn(client)
    await client.query('commit')
    return result
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw translateDbError(err)
  } finally {
    client.release()
  }
}

function translateDbError(err: unknown) {
  if (err instanceof ConfigError) return err
  const e = err as { code?: string; message?: string }
  if (e.code === '42P01') {
    globalForPool.__tgSchema = undefined
    return new ConfigError(`В базе нет нужной таблицы (${e.message ?? '42P01'}). Схема обновится автоматически при следующем запросе — обновите страницу.`)
  }
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === '28P01' || e.code === '3D000') {
    return new ConfigError(`Нет подключения к базе данных: ${e.message ?? e.code}`)
  }
  if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || e.code === 'SELF_SIGNED_CERT_IN_CHAIN' || e.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return new ConfigError(`Сертификат базы данных не прошёл проверку (${e.code}). Проверьте хост в DATABASE_URL и DATABASE_SSL_SERVERNAME.`)
  }
  if (e.code === '57014') {
    return new ConfigError('Запрос к базе выполнялся слишком долго и был остановлен (statement_timeout).')
  }
  return err
}
