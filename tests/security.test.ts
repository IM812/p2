import { afterEach, describe, expect, it, vi } from 'vitest'
import { decryptSession, encryptSession } from '../lib/runtime/crypto'

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

describe('session encryption', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSession('1BVtsOK8Bu...session')
    const b = encryptSession('1BVtsOK8Bu...session')
    expect(a).not.toBe(b)
    expect(decryptSession(a)).toBe('1BVtsOK8Bu...session')
  })

  it('rejects tampered ciphertext', () => {
    const parts = encryptSession('secret').split('.')
    parts[3] = Buffer.from('tampered').toString('base64url')
    expect(() => decryptSession(parts.join('.'))).toThrow()
  })
})

describe('admin session tokens', () => {
  afterEach(() => {
    delete process.env.ADMIN_LOGIN
    delete process.env.ADMIN_PASSWORD
  })

  it('verifies only tokens signed with the current credentials and not expired', async () => {
    process.env.ADMIN_LOGIN = 'admin'
    process.env.ADMIN_PASSWORD = 'secret1'
    const auth = await import('../lib/server/admin-auth')
    const claims = { id: 'owner', version: '0' }
    const { token } = auth.createSessionToken(claims)
    expect(auth.verifySessionToken(token)).toEqual(claims)
    expect(auth.verifySessionToken(token.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')))).toBeNull()
    expect(auth.verifySessionToken(auth.createSessionToken(claims, -1).token)).toBeNull()
    expect(auth.verifyCredentials('admin', 'secret1')).toBe(true)
    expect(auth.verifyCredentials(' admin ', 'secret1')).toBe(true)
    expect(auth.verifyCredentials('admin', 'wrong')).toBe(false)
    expect(auth.verifyCredentials('other', 'secret1')).toBe(false)

    process.env.ADMIN_PASSWORD = 'rotated-password-1'
    expect(auth.verifySessionToken(token)).toBeNull()
  })

  it('API rejects requests when credentials are not configured or the password is too short', async () => {
    const auth = await import('../lib/server/admin-session')
    expect((await auth.requireAdmin())?.status).toBe(503)
    process.env.ADMIN_PASSWORD = 'secret1'
    expect((await auth.requireAdmin())?.status).toBe(503)
    process.env.ADMIN_LOGIN = 'admin'
    process.env.ADMIN_PASSWORD = '12345'
    expect((await auth.requireAdmin())?.status).toBe(503)
  })

  it('API rejects requests without a session cookie', async () => {
    process.env.ADMIN_LOGIN = 'admin'
    process.env.ADMIN_PASSWORD = 'secret1'
    const auth = await import('../lib/server/admin-session')
    const res = await auth.requireAdmin()
    expect(res?.status).toBe(401)
  })
})
