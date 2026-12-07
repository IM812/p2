import { describe, expect, it } from 'vitest'
import { TIMEWEB_CLOUD_CA } from '../lib/server/certs/timeweb-cloud-ca'
import { databaseConnection, normalizeDatabaseUrl, readDatabaseUrl } from '../lib/server/db-url'

const URL_ = 'postgresql://user:pass@185.207.65.207:5432/db?sslmode=require'
const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv

describe('normalizeDatabaseUrl', () => {
  it('keeps a plain connection string', () => {
    expect(normalizeDatabaseUrl(URL_)).toBe(URL_)
  })

  it('extracts the URL from a pasted psql command', () => {
    expect(normalizeDatabaseUrl(`psql '${URL_}'`)).toBe(URL_)
    expect(normalizeDatabaseUrl(`psql "${URL_}"`)).toBe(URL_)
  })

  it('returns null for empty values', () => {
    expect(normalizeDatabaseUrl('  ')).toBeNull()
    expect(normalizeDatabaseUrl(undefined)).toBeNull()
  })

  it('falls back to POSTGRES_URL', () => {
    expect(readDatabaseUrl(env({ POSTGRES_URL: URL_ }))).toBe(URL_)
  })
})

describe('databaseConnection', () => {
  it('verifies Timeweb hosts against the embedded CA and strips ssl params from the URL', () => {
    const c = databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@abc.twc1.net:5432/db?sslmode=require&sslrootcert=system' }))!
    expect(c.tls.mode).toBe('verify')
    expect(c.ssl).toMatchObject({ ca: TIMEWEB_CLOUD_CA, rejectUnauthorized: true, servername: 'abc.twc1.net' })
    expect(c.connectionString).toBe('postgresql://u:p@abc.twc1.net:5432/db')
  })

  it('verifies an IP connection when DATABASE_SSL_SERVERNAME names the Timeweb host', () => {
    const c = databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@185.207.65.207:5432/db', DATABASE_SSL_SERVERNAME: 'abc.twc1.net' }))!
    expect(c.tls.mode).toBe('verify')
    expect(c.ssl).toMatchObject({ servername: 'abc.twc1.net', rejectUnauthorized: true })
  })

  it('still encrypts a remote IP without a known name, but reports that the server is not verified', () => {
    const c = databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@185.207.65.207:5432/db' }))!
    expect(c.ssl).toEqual({ rejectUnauthorized: false })
    expect(c.tls.mode).toBe('encrypt-only')
    expect(c.tls.detail).toMatch(/DATABASE_SSL_SERVERNAME/)
  })

  it('uses system CAs for verify-full on other providers', () => {
    const c = databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@ep-x.neon.tech/db?sslmode=verify-full' }))!
    expect(c.ssl).toEqual({ rejectUnauthorized: true, servername: 'ep-x.neon.tech' })
  })

  it('keeps local development and explicit sslmode=disable unencrypted', () => {
    expect(databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }))!.ssl).toBe(false)
    expect(databaseConnection(env({ DATABASE_URL: 'postgresql://u:p@db.internal:5432/db?sslmode=disable' }))!.ssl).toBe(false)
  })

  it('preserves special characters in the password', () => {
    const c = databaseConnection(env({ DATABASE_URL: 'postgresql://gen_user:a%3D9%3Ab%24c%29d@abc.twc1.net:5432/db' }))!
    expect(decodeURIComponent(new URL(c.connectionString).password)).toBe('a=9:b$c)d')
  })
})
