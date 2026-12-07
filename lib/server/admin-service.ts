import 'server-only'
import { cookies } from 'next/headers'
import {
  ADMIN_LOGIN_RE,
  MIN_NEW_ADMIN_PASSWORD,
  type AdminAccount,
  type AdminIdentity,
  type AdminMe,
  type AdminsApi,
  type AuditEntry,
  type AuditKind,
} from '../api/admins'
import { ServiceError } from '../api/service'
import { actionLabel } from '../audit-labels'
import { covers, normalizePermissions, type Permissions } from '../permissions'
import { ADMIN_COOKIE, OWNER_ID, createSessionToken, ownerIdentity, passwordFingerprint, sessionCookieOptions, verifyCredentials } from './admin-auth'
import { currentAdmin } from './admin-context'
import { invalidateAdminCache } from './admin-session'
import { q, q1 } from './db'
import { burnPasswordCheck, hashPassword, verifyPassword } from './passwords'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECRET_KEY_RE = /pass|secret|token|hash|code|session|cookie|api_?key|apihash|authorization/i
const MAX_STRING = 200
const MAX_DETAILS = 1500

function me(): AdminIdentity {
  const admin = currentAdmin()
  if (!admin) throw new ServiceError('Требуется вход в панель')
  return admin
}

/** Arguments of a write call without secrets and with long values cut, so the log stays readable and safe. */
export function sanitizeDetails(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value
  if (depth >= 3) return '…'
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map((v) => sanitizeDetails(v, depth + 1))
    return value.length > 20 ? [...items, `… ещё ${value.length - 20}`] : items
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      out[k] = SECRET_KEY_RE.test(k) ? '***' : sanitizeDetails(v, depth + 1)
    }
    return out
  }
  return String(value)
}

export interface AuditInput {
  admin: Pick<AdminIdentity, 'id' | 'login' | 'name'> | null
  loginAttempt?: string
  kind: AuditKind
  action: string
  ok?: boolean
  error?: string | null
  args?: unknown
  ip?: string | null
}

/** Never throws: a failing log must not block the action itself. */
export async function recordAudit(input: AuditInput) {
  try {
    let details = input.args === undefined ? null : JSON.stringify(sanitizeDetails(input.args))
    if (details && details.length > MAX_DETAILS) details = JSON.stringify({ truncated: details.slice(0, MAX_DETAILS) })
    await q(
      `insert into admin_audit (admin_id, admin_login, admin_name, kind, action, summary, details, ok, error, ip)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
      [
        input.admin?.id ?? null,
        input.admin?.login ?? input.loginAttempt?.slice(0, 64) ?? '',
        input.admin?.name ?? '',
        input.kind,
        input.action,
        actionLabel(input.action),
        details,
        input.ok ?? true,
        input.error?.slice(0, 500) ?? null,
        input.ip ?? null,
      ],
    )
    if (Math.random() < 0.01) await q(`delete from admin_audit where at < now() - interval '180 days'`)
  } catch (err) {
    console.error('[audit] write failed', err)
  }
}

interface AdminRow {
  id: string
  login: string
  name: string
  permissions: unknown
  active: boolean
  password_hash: string
  created_by: string | null
  created_at: Date | string
  last_login_at: Date | string | null
  changes30d?: number
}

const iso = (v: Date | string | null) => (v == null ? null : new Date(v).toISOString())

function mapAdmin(r: AdminRow): AdminAccount {
  return {
    id: r.id,
    login: r.login,
    name: r.name,
    isOwner: false,
    permissions: normalizePermissions(r.permissions),
    active: r.active,
    createdAt: iso(r.created_at),
    createdBy: r.created_by,
    lastLoginAt: iso(r.last_login_at),
    changes30d: r.changes30d ?? 0,
  }
}

const SELECT_ADMIN = `select u.*, (select count(*)::int from admin_audit a where a.admin_id = u.id::text and a.kind = 'change' and a.at > now() - interval '30 days') as changes30d
  from admin_users u`

async function loadAdmin(id: string) {
  if (!UUID_RE.test(id)) throw new ServiceError('Администратор не найден')
  const row = await q1<AdminRow>(`${SELECT_ADMIN} where u.id = $1`, [id])
  if (!row) throw new ServiceError('Администратор не найден')
  return row
}

function validateLogin(raw: unknown) {
  const login = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!ADMIN_LOGIN_RE.test(login)) {
    throw new ServiceError('Логин: 3–32 символа, латиница, цифры, точка, дефис или подчёркивание', 'login')
  }
  if (login === ownerIdentity().login.toLowerCase()) throw new ServiceError('Этот логин занят владельцем панели', 'login')
  return login
}

function validateName(raw: unknown) {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (name.length < 1 || name.length > 60) throw new ServiceError('Имя: от 1 до 60 символов', 'name')
  return name
}

function validatePassword(raw: unknown, field = 'password') {
  if (typeof raw !== 'string' || raw.length < MIN_NEW_ADMIN_PASSWORD) {
    throw new ServiceError(`Пароль: не короче ${MIN_NEW_ADMIN_PASSWORD} символов`, field)
  }
  if (raw.length > 200) throw new ServiceError('Пароль слишком длинный', field)
  return raw
}

/** You cannot hand out more than you have, and cannot manage someone who outranks you. */
function assertCanGrant(actor: AdminIdentity, permissions: Permissions) {
  if (!actor.isOwner && !covers(actor.permissions, permissions)) {
    throw new ServiceError('Нельзя выдать права выше собственных', 'permissions')
  }
}

function assertCanManage(actor: AdminIdentity, target: AdminAccount) {
  if (!actor.isOwner && !covers(actor.permissions, target.permissions)) {
    throw new ServiceError('Нельзя изменять администратора с более широкими правами')
  }
}

function ownerAccount(): AdminAccount {
  return { ...ownerIdentity(), active: true, createdAt: null, createdBy: null, lastLoginAt: null, changes30d: 0 }
}

export type LoginResult = { admin: AdminIdentity; version: string } | null

/** Checks owner credentials first, then database administrators. */
export async function authenticate(login: string, password: string): Promise<LoginResult> {
  if (verifyCredentials(login, password)) return { admin: ownerIdentity(), version: '0' }
  const normalized = login.trim().toLowerCase()
  if (!normalized || normalized.length > 64 || password.length > 200) return null
  const row = await q1<AdminRow>('select * from admin_users where lower(login) = $1', [normalized])
  if (!row) {
    await burnPasswordCheck(password)
    return null
  }
  const ok = await verifyPassword(password, row.password_hash)
  if (!ok || !row.active) return null
  await q('update admin_users set last_login_at = now() where id = $1', [row.id])
  const account = mapAdmin(row)
  return { admin: account, version: passwordFingerprint(row.password_hash) }
}

async function readPrefs(key: string) {
  const row = await q1<{ data: { hideSetup?: boolean } }>('select data from admin_prefs where admin_key = $1', [key])
  return { hideSetup: !!row?.data?.hideSetup }
}

export const adminService: AdminsApi = {
  async getMe() {
    const admin = me()
    const result: AdminMe = { ...admin, prefs: await readPrefs(admin.id) }
    return result
  },

  async setMyPref(key, value) {
    const admin = me()
    if (key !== 'hideSetup') throw new ServiceError('Неизвестная настройка')
    await q(
      `insert into admin_prefs (admin_key, data) values ($1, jsonb_build_object($2::text, $3::boolean))
       on conflict (admin_key) do update set data = admin_prefs.data || excluded.data`,
      [admin.id, key, !!value],
    )
    return readPrefs(admin.id)
  },

  async changeMyPassword(current, next) {
    const admin = me()
    if (admin.isOwner) throw new ServiceError('Пароль владельца задаётся переменной ADMIN_PASSWORD в настройках проекта')
    const row = await loadAdmin(admin.id)
    if (typeof current !== 'string' || !(await verifyPassword(current, row.password_hash))) {
      throw new ServiceError('Текущий пароль указан неверно', 'current')
    }
    const hash = await hashPassword(validatePassword(next, 'next'))
    await q('update admin_users set password_hash = $2, updated_at = now() where id = $1', [admin.id, hash])
    invalidateAdminCache(admin.id)
    const { token, maxAge } = createSessionToken({ id: admin.id, version: passwordFingerprint(hash) })
    const store = await cookies()
    store.set(ADMIN_COOKIE, token, sessionCookieOptions(maxAge))
  },

  async listAdmins() {
    const rows = await q<AdminRow>(`${SELECT_ADMIN} order by u.created_at`)
    return [ownerAccount(), ...rows.map(mapAdmin)]
  },

  async createAdmin(input) {
    const actor = me()
    const login = validateLogin(input?.login)
    const name = validateName(input?.name)
    const password = validatePassword(input?.password)
    const permissions = normalizePermissions(input?.permissions)
    assertCanGrant(actor, permissions)
    const hash = await hashPassword(password)
    try {
      const row = await q1<AdminRow>(
        `insert into admin_users (login, name, password_hash, permissions, created_by)
         values ($1, $2, $3, $4::jsonb, $5) returning *`,
        [login, name, hash, JSON.stringify(permissions), actor.name],
      )
      return mapAdmin(row!)
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ServiceError('Такой логин уже занят', 'login')
      throw err
    }
  },

  async updateAdmin(id, patch) {
    const actor = me()
    if (id === OWNER_ID) throw new ServiceError('Права владельца изменить нельзя: он задаётся переменными окружения')
    const target = mapAdmin(await loadAdmin(id))
    const self = id === actor.id
    if (self && (patch.permissions !== undefined || patch.active !== undefined)) {
      throw new ServiceError('Свои права и доступ менять нельзя — это может сделать другой администратор')
    }
    assertCanManage(actor, target)
    const name = patch.name === undefined ? target.name : validateName(patch.name)
    const permissions = patch.permissions === undefined ? target.permissions : normalizePermissions(patch.permissions)
    if (patch.permissions !== undefined) assertCanGrant(actor, permissions)
    const active = patch.active === undefined ? target.active : !!patch.active
    await q('update admin_users set name = $2, permissions = $3::jsonb, active = $4, updated_at = now() where id = $1', [
      id,
      name,
      JSON.stringify(permissions),
      active,
    ])
    invalidateAdminCache(id)
    return mapAdmin(await loadAdmin(id))
  },

  async resetAdminPassword(id, password) {
    const actor = me()
    if (id === OWNER_ID) throw new ServiceError('Пароль владельца задаётся переменной ADMIN_PASSWORD')
    const target = mapAdmin(await loadAdmin(id))
    assertCanManage(actor, target)
    const hash = await hashPassword(validatePassword(password))
    await q('update admin_users set password_hash = $2, updated_at = now() where id = $1', [id, hash])
    invalidateAdminCache(id)
  },

  async deleteAdmin(id) {
    const actor = me()
    if (id === OWNER_ID || id === actor.id) throw new ServiceError('Эту учётную запись удалить нельзя')
    const target = mapAdmin(await loadAdmin(id))
    assertCanManage(actor, target)
    await q('delete from admin_users where id = $1', [id])
    await q('delete from admin_prefs where admin_key = $1', [id])
    invalidateAdminCache(id)
  },

  async listAuditLog(query) {
    const page = Math.max(1, Math.floor(query.page ?? 1))
    const pageSize = Math.min(100, Math.max(10, Math.floor(query.pageSize ?? 50)))
    const where: string[] = []
    const params: unknown[] = []
    const add = (sql: string, value: unknown) => {
      params.push(value)
      where.push(sql.replace('?', `$${params.length}`))
    }
    if (query.adminId) add('admin_id = ?', query.adminId)
    if (query.kind === 'changes') where.push(`kind = 'change'`)
    if (query.kind === 'access') where.push(`kind = 'access'`)
    if (query.kind === 'problems') where.push(`(ok = false or kind = 'denied')`)
    const search = query.search?.trim().slice(0, 100)
    if (search) {
      add(`(admin_name ilike ? or admin_login ilike ? or summary ilike ? or action ilike ? or details::text ilike ?)`, `%${search.replace(/[%_\\]/g, '\\$&')}%`)
    }
    const clause = where.length ? `where ${where.join(' and ')}` : ''
    const total = (await q1<{ n: number }>(`select count(*)::int as n from admin_audit ${clause}`, params))?.n ?? 0
    const rows = await q<Record<string, unknown>>(
      `select * from admin_audit ${clause} order by at desc, id desc limit ${pageSize} offset ${(page - 1) * pageSize}`,
      params,
    )
    const items: AuditEntry[] = rows.map((r) => ({
      id: String(r.id),
      at: new Date(r.at as string).toISOString(),
      adminId: (r.admin_id as string | null) ?? null,
      adminLogin: String(r.admin_login ?? ''),
      adminName: String(r.admin_name ?? ''),
      kind: r.kind as AuditKind,
      action: String(r.action),
      summary: String(r.summary ?? ''),
      details: r.details ?? null,
      ok: !!r.ok,
      error: (r.error as string | null) ?? null,
      ip: (r.ip as string | null) ?? null,
    }))
    return { items, total, page, pageSize }
  },
}
