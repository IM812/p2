import Link from 'next/link'
import type { AccountRoles, AccountView, NamedRef } from '@/lib/api/service'
import { cn } from '@/lib/utils'

export type AccountRoleKey = 'sender' | 'spammer' | 'inviter' | 'neurocommenter' | 'asker' | 'answerer'

export const ACCOUNT_ROLE_LABELS: Record<AccountRoleKey, string> = {
  sender: 'Сендер',
  spammer: 'Чаттер',
  inviter: 'Инвайтер',
  neurocommenter: 'Нейрокомментатор',
  asker: 'Провокатор',
  answerer: 'Отвечающий',
}

export const ACCOUNT_ROLE_HINTS: Record<AccountRoleKey, string> = {
  sender: 'пишет авторам заявок в ЛС',
  spammer: 'отвечает авторам в чате',
  inviter: 'приглашает людей в ваш чат или канал',
  neurocommenter: 'комментирует посты каналов',
  asker: 'задаёт вопрос в сценарии провокации',
  answerer: 'отвечает рекомендацией в сценарии провокации',
}

interface RoleEntry {
  key: AccountRoleKey
  refs: NamedRef[]
  href: (ref?: NamedRef) => string
}

export function accountRoleEntries(roles: AccountRoles): RoleEntry[] {
  const entries: RoleEntry[] = []
  if (roles.senderIn.length) entries.push({ key: 'sender', refs: roles.senderIn, href: (r) => `/categories/${r?.id}?tab=roles` })
  if (roles.spammerIn.length) entries.push({ key: 'spammer', refs: roles.spammerIn, href: (r) => `/categories/${r?.id}?tab=roles` })
  if (roles.inviterIn.length) entries.push({ key: 'inviter', refs: roles.inviterIn, href: (r) => `/categories/${r?.id}?tab=invite` })
  if (roles.neurocommenter) entries.push({ key: 'neurocommenter', refs: [], href: () => '/neurocommenting' })
  if (roles.askerIn.length) entries.push({ key: 'asker', refs: roles.askerIn, href: () => '/provocations' })
  if (roles.answererIn.length) entries.push({ key: 'answerer', refs: roles.answererIn, href: () => '/provocations' })
  return entries
}

export function hasAccountRole(account: AccountView, role: AccountRoleKey | 'none') {
  const r = account.roles
  switch (role) {
    case 'sender':
      return r.senderIn.length > 0
    case 'spammer':
      return r.spammerIn.length > 0
    case 'inviter':
      return r.inviterIn.length > 0
    case 'neurocommenter':
      return r.neurocommenter
    case 'asker':
      return r.askerIn.length > 0
    case 'answerer':
      return r.answererIn.length > 0
    case 'none':
      return accountRoleEntries(r).length === 0
  }
}

function RoleChip({ label, className }: { label: string; className?: string }) {
  return <span className={cn('inline-flex shrink-0 items-center rounded-sm bg-secondary px-1.5 py-0.5 text-[11px] font-medium leading-none text-secondary-foreground', className)}>{label}</span>
}

/** Compact role chips for tables: role name plus where it is assigned. */
export function AccountRoleBadges({ roles, className }: { roles: AccountRoles; className?: string }) {
  const entries = accountRoleEntries(roles)
  if (!entries.length) return <span className={cn('text-xs text-muted-foreground', className)}>Только парсинг</span>
  return (
    <ul className={cn('flex flex-col gap-1', className)}>
      {entries.map((e) => (
        <li key={e.key} className="flex min-w-0 items-center gap-1.5 text-xs">
          <RoleChip label={ACCOUNT_ROLE_LABELS[e.key]} />
          {e.refs.length > 0 && (
            <span className="truncate text-muted-foreground" title={e.refs.map((r) => r.name).join(', ')}>
              {e.refs.map((r) => r.name).join(', ')}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** Detailed role list for the account page, with links to where each role is configured. */
export function AccountRoleList({ roles }: { roles: AccountRoles }) {
  const entries = accountRoleEntries(roles)
  if (!entries.length) return null
  return (
    <ul className="flex flex-col gap-2 border-t pt-2">
      <li className="text-xs text-muted-foreground">Задействован в настройках:</li>
      {entries.map((e) => (
        <li key={e.key} className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <RoleChip label={ACCOUNT_ROLE_LABELS[e.key]} />
            <span className="text-xs text-muted-foreground">{ACCOUNT_ROLE_HINTS[e.key]}</span>
          </span>
          {e.refs.length > 0 ? (
            <span className="flex flex-wrap gap-x-2 gap-y-0.5 text-sm">
              {e.refs.map((r) => (
                <Link key={r.id} href={e.href(r)} className="text-primary hover:underline">
                  {r.name}
                </Link>
              ))}
            </span>
          ) : (
            <Link href={e.href()} className="text-sm text-primary hover:underline">
              Настройки нейрокомментинга
            </Link>
          )}
        </li>
      ))}
    </ul>
  )
}
