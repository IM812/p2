import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import type { ConnectionOptions } from 'node:tls'
import { TIMEWEB_CLOUD_CA } from './certs/timeweb-cloud-ca'

const CONNECTION_STRING = /postgres(?:ql)?:\/\/[^\s'"]+/i
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const TIMEWEB_HOST = /\.twc1\.net$/i
// node-postgres lets these URL params override the explicit `ssl` option, so they are consumed here instead.
const SSL_PARAMS = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl', 'uselibpqcompat']

/**
 * Hosting dashboards (Timeweb among them) offer a ready-made `psql '...'` command next to the plain
 * connection string. Pasting that into DATABASE_URL is a common slip, so pull the URL out of it.
 */
export function normalizeDatabaseUrl(raw: string | undefined | null): string | null {
  const value = raw?.trim()
  if (!value) return null
  return value.match(CONNECTION_STRING)?.[0] ?? value
}

export function readDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  return normalizeDatabaseUrl(env.DATABASE_URL) ?? normalizeDatabaseUrl(env.POSTGRES_URL)
}

export type TlsMode = 'off' | 'verify' | 'encrypt-only'

export interface DatabaseConnection {
  connectionString: string
  ssl: ConnectionOptions | false
  tls: { mode: TlsMode; detail: string }
}

/**
 * Follows libpq semantics so the URL means what Postgres docs say: `verify-ca`/`verify-full` check the certificate,
 * `require`/`prefer`/unset only encrypt. A known CA (Timeweb, DATABASE_CA_CERT, sslrootcert) always upgrades to full
 * verification. Remote hosts are never contacted in plaintext unless `sslmode=disable` is explicit.
 */
export function databaseConnection(env: NodeJS.ProcessEnv = process.env): DatabaseConnection | null {
  const raw = readDatabaseUrl(env)
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { connectionString: raw, ssl: { rejectUnauthorized: false }, tls: { mode: 'encrypt-only', detail: 'адрес базы не разобран, сертификат не проверяется' } }
  }

  const sslmode = url.searchParams.get('sslmode')?.toLowerCase() ?? null
  const rootCertPath = url.searchParams.get('sslrootcert')
  for (const p of SSL_PARAMS) url.searchParams.delete(p)
  const connectionString = url.toString()
  const host = url.hostname.toLowerCase()

  if (sslmode === 'disable' || (!sslmode && LOCAL_HOSTS.has(host))) {
    return { connectionString, ssl: false, tls: { mode: 'off', detail: 'без шифрования' } }
  }

  const servername = env.DATABASE_SSL_SERVERNAME?.trim() || (isIP(host) ? null : host)
  const ca = customCa(env, rootCertPath) ?? (servername && TIMEWEB_HOST.test(servername) ? { pem: TIMEWEB_CLOUD_CA, source: 'CA Timeweb Cloud' } : null)

  if (ca && servername) {
    return {
      connectionString,
      ssl: { ca: ca.pem, rejectUnauthorized: true, servername },
      tls: { mode: 'verify', detail: `сертификат проверен (${ca.source}, ${servername})` },
    }
  }
  if (sslmode === 'verify-full' || sslmode === 'verify-ca') {
    return {
      connectionString,
      ssl: { rejectUnauthorized: true, ...(ca ? { ca: ca.pem } : {}), ...(servername ? { servername } : {}) },
      tls: { mode: 'verify', detail: `сертификат проверен (${ca?.source ?? 'системные CA'})` },
    }
  }
  const why = isIP(host) && !servername ? 'подключение по IP: задайте DATABASE_SSL_SERVERNAME для проверки сертификата' : 'сертификат не проверяется'
  return { connectionString, ssl: { rejectUnauthorized: false }, tls: { mode: 'encrypt-only', detail: `шифрование без проверки сервера (${why})` } }
}

function customCa(env: NodeJS.ProcessEnv, rootCertPath: string | null) {
  const inline = env.DATABASE_CA_CERT?.trim()
  if (inline) return { pem: inline.replace(/\\n/g, '\n'), source: 'DATABASE_CA_CERT' }
  if (rootCertPath && rootCertPath !== 'system') {
    try {
      return { pem: readFileSync(rootCertPath, 'utf8'), source: rootCertPath }
    } catch (err) {
      throw new Error(`Не удалось прочитать sslrootcert (${rootCertPath}): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return null
}
