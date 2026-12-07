import type { ID, Page } from '../types'
import type { Permissions } from '../permissions'

export const MIN_NEW_ADMIN_PASSWORD = 8
export const ADMIN_LOGIN_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/

export interface AdminIdentity {
  /** 'owner' для учётной записи из переменных окружения, иначе uuid. */
  id: string
  login: string
  name: string
  isOwner: boolean
  permissions: Permissions
}

export interface AdminMe extends AdminIdentity {
  prefs: { hideSetup: boolean }
}

export interface AdminAccount extends AdminIdentity {
  active: boolean
  createdAt: string | null
  createdBy: string | null
  lastLoginAt: string | null
  /** Изменений за последние 30 дней. */
  changes30d: number
}

export type AuditKind = 'change' | 'access' | 'denied'

export interface AuditEntry {
  id: string
  at: string
  adminId: string | null
  adminLogin: string
  adminName: string
  kind: AuditKind
  action: string
  summary: string
  details: unknown
  ok: boolean
  error: string | null
  ip: string | null
}

export interface AuditQuery {
  adminId?: string
  /** all — всё; changes — изменения; access — входы и выходы; problems — ошибки, отказы и неудачные входы. */
  kind?: 'all' | 'changes' | 'access' | 'problems'
  search?: string
  page?: number
  pageSize?: number
}

export interface NewAdminInput {
  login: string
  name: string
  password: string
  permissions: Permissions
}

export interface AdminsApi {
  getMe(): Promise<AdminMe>
  setMyPref(key: 'hideSetup', value: boolean): Promise<AdminMe['prefs']>
  changeMyPassword(current: string, next: string): Promise<void>
  listAdmins(): Promise<AdminAccount[]>
  createAdmin(input: NewAdminInput): Promise<AdminAccount>
  updateAdmin(id: ID, patch: { name?: string; permissions?: Permissions; active?: boolean }): Promise<AdminAccount>
  resetAdminPassword(id: ID, password: string): Promise<void>
  deleteAdmin(id: ID): Promise<void>
  listAuditLog(query: AuditQuery): Promise<Page<AuditEntry>>
}
