import { cookies } from 'next/headers'
import {
  ADMIN_CONFIG_HINT,
  ADMIN_COOKIE,
  clientIp,
  createSessionToken,
  isAdminAuthConfigured,
  isCrossSiteWrite,
  sessionCookieOptions,
} from '@/lib/server/admin-auth'
import { authenticate, recordAudit } from '@/lib/server/admin-service'
import { getSessionAdmin } from '@/lib/server/admin-session'
import { q, q1 } from '@/lib/server/db'

const WINDOW_MINUTES = 15
const MAX_PER_IP = 10
/** Caps distributed guessing from many addresses; a real admin still gets in after the window passes. */
const MAX_TOTAL = 100

const memoryAttempts = new Map<string, { count: number; resetAt: number }>()

function memoryBlocked(ip: string) {
  const entry = memoryAttempts.get(ip)
  return !!entry && entry.resetAt > Date.now() && entry.count >= MAX_PER_IP
}

function memoryFail(ip: string) {
  const now = Date.now()
  const entry = memoryAttempts.get(ip)
  if (!entry || entry.resetAt < now) memoryAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MINUTES * 60_000 })
  else entry.count++
}

async function isBlocked(ip: string) {
  if (memoryBlocked(ip)) return true
  try {
    const row = await q1<{ per_ip: number; total: number }>(
      `select count(*) filter (where ip = $1)::int as per_ip, count(*)::int as total
       from login_attempts where created_at > now() - make_interval(mins => $2)`,
      [ip, WINDOW_MINUTES],
    )
    return !!row && (row.per_ip >= MAX_PER_IP || row.total >= MAX_TOTAL)
  } catch {
    return false
  }
}

async function recordFailure(ip: string) {
  memoryFail(ip)
  try {
    await q('insert into login_attempts (ip) values ($1)', [ip])
    await q(`delete from login_attempts where created_at < now() - interval '1 day'`)
  } catch {
    // The in-memory counter still throttles this instance when the database is unavailable.
  }
}

export async function POST(req: Request) {
  if (isCrossSiteWrite(req)) return Response.json({ error: 'Запрос с чужого сайта отклонён' }, { status: 403 })
  if (!isAdminAuthConfigured()) {
    return Response.json({ error: `${ADMIN_CONFIG_HINT} Затем вход заработает.` }, { status: 503 })
  }
  const ip = clientIp(req)
  if (await isBlocked(ip)) {
    return Response.json({ error: `Слишком много неудачных попыток. Повторите через ${WINDOW_MINUTES} минут.` }, { status: 429 })
  }

  const body = await req.json().catch(() => null)
  const login = typeof body?.login === 'string' ? body.login : ''
  const password = typeof body?.password === 'string' ? body.password : ''
  let result: Awaited<ReturnType<typeof authenticate>> = null
  try {
    result = await authenticate(login, password)
  } catch (err) {
    // Without a database only the owner account (environment variables) can sign in.
    console.error('[auth] database login failed', err)
  }
  if (!result) {
    await recordFailure(ip)
    await recordAudit({ admin: null, loginAttempt: login.trim(), kind: 'access', action: 'login_failed', ok: false, error: 'Неверный логин или пароль', ip })
    return Response.json({ error: 'Неверный логин или пароль' }, { status: 401 })
  }

  memoryAttempts.delete(ip)
  await q('delete from login_attempts where ip = $1', [ip]).catch(() => undefined)
  const { token, maxAge } = createSessionToken({ id: result.admin.id, version: result.version })
  const store = await cookies()
  store.set(ADMIN_COOKIE, token, sessionCookieOptions(maxAge))
  await recordAudit({ admin: result.admin, kind: 'access', action: 'login', ip })
  return Response.json({ ok: true })
}

export async function DELETE(req: Request) {
  if (isCrossSiteWrite(req)) return Response.json({ error: 'Запрос с чужого сайта отклонён' }, { status: 403 })
  const admin = await getSessionAdmin().catch(() => null)
  const store = await cookies()
  store.set(ADMIN_COOKIE, '', sessionCookieOptions(0))
  if (admin) await recordAudit({ admin, kind: 'access', action: 'logout', ip: clientIp(req) })
  return Response.json({ ok: true })
}
