import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { FULL_ACCESS } from '../permissions'
import type { AdminIdentity } from '../api/admins'

export const ADMIN_COOKIE = 'tg_admin_session'
const DEFAULT_TTL_HOURS = 12

export const OWNER_ID = 'owner'
export const MIN_ADMIN_PASSWORD_LENGTH = 6
export const ADMIN_CONFIG_HINT = `Задайте переменные окружения ADMIN_LOGIN и ADMIN_PASSWORD (пароль не короче ${MIN_ADMIN_PASSWORD_LENGTH} символов).`

export function isAdminAuthConfigured() {
  return !!process.env.ADMIN_LOGIN?.trim() && (process.env.ADMIN_PASSWORD?.length ?? 0) >= MIN_ADMIN_PASSWORD_LENGTH
}

/** The account from ADMIN_LOGIN / ADMIN_PASSWORD: always has full access and cannot be locked out from the panel. */
export function ownerIdentity(): AdminIdentity {
  return {
    id: OWNER_ID,
    login: process.env.ADMIN_LOGIN?.trim() ?? '',
    name: process.env.ADMIN_NAME?.trim() || 'Владелец',
    isOwner: true,
    permissions: FULL_ACCESS,
  }
}

// The signing key is derived from the credentials, so changing ADMIN_LOGIN or ADMIN_PASSWORD invalidates every session.
function signingKey() {
  return createHash('sha256').update(`tg-admin-session:${process.env.ADMIN_LOGIN?.trim() ?? ''}:${process.env.ADMIN_PASSWORD ?? ''}`).digest()
}

function sign(payload: string) {
  return createHmac('sha256', signingKey()).update(payload).digest('base64url')
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

export function clientIp(req: Request) {
  return req.headers.get('x-real-ip')?.trim() || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local'
}

/**
 * The session cookie is SameSite=None outside production (the v0 preview embeds the panel), so the browser attaches it
 * to requests started by any site. Writes are accepted only from the panel's own origin.
 */
export function isCrossSiteWrite(req: Request) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return false
  const site = req.headers.get('sec-fetch-site')
  if (site) return site !== 'same-origin' && site !== 'none'
  const origin = req.headers.get('origin')
  if (!origin) return false
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  try {
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

/** Production is served from its own domain, so the cookie can be Lax there; previews need None to work inside an iframe. */
export function sessionCookieOptions(maxAge: number) {
  const production = process.env.VERCEL_ENV === 'production'
  return { httpOnly: true, secure: true, sameSite: production ? ('lax' as const) : ('none' as const), path: '/', maxAge }
}

export interface SessionClaims {
  id: string
  /** Fingerprint of the password hash: changing the password signs the administrator out everywhere. */
  version: string
}

/** Token: `<id>.<expires>.<version>.<signature>`. */
export function createSessionToken(claims: SessionClaims, ttlHours = DEFAULT_TTL_HOURS) {
  const payload = `${claims.id}.${Date.now() + ttlHours * 3_600_000}.${claims.version}`
  return { token: `${payload}.${sign(payload)}`, maxAge: ttlHours * 3600 }
}

/** Checks the signature and expiry only; whether the administrator still exists is checked against the database. */
export function verifySessionToken(token: string | undefined | null): SessionClaims | null {
  if (!token || !isAdminAuthConfigured()) return null
  const parts = token.split('.')
  if (parts.length === 2) {
    // Sessions issued before multiple administrators existed belong to the owner.
    const [expires, sig] = parts
    return safeEqual(sig, sign(expires)) && Number(expires) > Date.now() ? { id: OWNER_ID, version: '0' } : null
  }
  if (parts.length !== 4) return null
  const [id, expires, version, sig] = parts
  if (!safeEqual(sig, sign(`${id}.${expires}.${version}`))) return null
  return Number(expires) > Date.now() ? { id, version } : null
}

function hashEqual(input: string, expected: string) {
  const a = createHash('sha256').update(input).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function verifyCredentials(login: string, password: string) {
  const expectedLogin = process.env.ADMIN_LOGIN?.trim()
  const expectedPassword = process.env.ADMIN_PASSWORD
  if (!expectedLogin || !expectedPassword) return false
  // Evaluate both comparisons so timing does not reveal which part was wrong.
  const loginOk = hashEqual(login.trim(), expectedLogin)
  const passwordOk = hashEqual(password, expectedPassword)
  return loginOk && passwordOk
}

export function passwordFingerprint(hash: string) {
  return createHash('sha256').update(hash).digest('hex').slice(0, 12)
}
