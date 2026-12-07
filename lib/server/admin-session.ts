import { cookies } from 'next/headers'
import type { AdminIdentity } from '../api/admins'
import { normalizePermissions } from '../permissions'
import { ADMIN_CONFIG_HINT, ADMIN_COOKIE, OWNER_ID, isAdminAuthConfigured, ownerIdentity, passwordFingerprint, verifySessionToken } from './admin-auth'
import { q1 } from './db'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CACHE_MS = 5_000

const cache = new Map<string, { at: number; admin: AdminIdentity | null; version: string }>()

/** Rights changes reach other server instances within a few seconds. */
export function invalidateAdminCache(id?: string) {
  if (id) cache.delete(id)
  else cache.clear()
}

async function loadAdmin(id: string) {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit
  const row = await q1<{ id: string; login: string; name: string; permissions: unknown; active: boolean; password_hash: string }>(
    'select id, login, name, permissions, active, password_hash from admin_users where id = $1',
    [id],
  )
  const entry =
    row && row.active
      ? {
          at: Date.now(),
          version: passwordFingerprint(row.password_hash),
          admin: { id: row.id, login: row.login, name: row.name, isOwner: false, permissions: normalizePermissions(row.permissions) },
        }
      : { at: Date.now(), version: '', admin: null }
  cache.set(id, entry)
  return entry
}

/** The administrator behind the current request cookie, or null when signed out, disabled or deleted. */
export async function getSessionAdmin(): Promise<AdminIdentity | null> {
  const store = await cookies()
  const claims = verifySessionToken(store.get(ADMIN_COOKIE)?.value)
  if (!claims) return null
  if (claims.id === OWNER_ID) return ownerIdentity()
  if (!UUID_RE.test(claims.id)) return null
  const entry = await loadAdmin(claims.id)
  return entry.admin && entry.version === claims.version ? entry.admin : null
}

export type Authorized = { admin: AdminIdentity; denied?: undefined } | { admin?: undefined; denied: Response }

export async function authorizeRequest(): Promise<Authorized> {
  if (!isAdminAuthConfigured()) {
    return { denied: Response.json({ error: `Доступ к панели не настроен. ${ADMIN_CONFIG_HINT}`, code: 'config' }, { status: 503 }) }
  }
  let admin: AdminIdentity | null
  try {
    admin = await getSessionAdmin()
  } catch (err) {
    console.error('[auth] session lookup failed', err)
    return { denied: Response.json({ error: 'База данных недоступна, войти не удалось проверить', code: 'config' }, { status: 503 }) }
  }
  if (!admin) return { denied: Response.json({ error: 'Требуется вход в панель', code: 'unauthorized' }, { status: 401 }) }
  return { admin }
}

/** Returns a Response when the request must be rejected, otherwise null. */
export async function requireAdmin(): Promise<Response | null> {
  const auth = await authorizeRequest()
  return auth.denied ?? null
}
