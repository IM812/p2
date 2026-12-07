'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { ACCOUNT_ROLES, type AccountRole, type ID } from '@/lib/types'
import { cn } from '@/lib/utils'

export const ROLE_META: Record<AccountRole, { label: string; hint: string }> = {
  universal: { label: 'Универсальный', hint: 'читает чаты и собирает заявки' },
  sender: { label: 'Сендер', hint: 'пишет авторам заявок в ЛС' },
  spammer: { label: 'Чаттер', hint: 'отвечает авторам в чатах' },
  inviter: { label: 'Инвайтер', hint: 'приглашает людей в ваш чат' },
  neurocommenter: { label: 'Нейрокомментатор', hint: 'комментирует посты каналов' },
}

export const ROLE_ITEMS = ACCOUNT_ROLES.map((r) => ({ value: r, label: ROLE_META[r].label }))

export async function saveAccountsRole(ids: ID[], role: AccountRole) {
  await Promise.all(ids.map((id) => api.updateAccount(id, { role })))
  await revalidate('accounts', 'account')
}

/** Picks the account's single role; saves immediately. */
export function AccountRoleSelect({
  accountId,
  accountName,
  role,
  className,
  withHint,
}: {
  accountId: ID
  accountName: string
  role: AccountRole
  className?: string
  withHint?: boolean
}) {
  const [pending, setPending] = useState<AccountRole | null>(null)

  async function change(next: AccountRole) {
    if (next === role) return
    setPending(next)
    try {
      await saveAccountsRole([accountId], next)
      toast.success(`${accountName}: роль «${ROLE_META[next].label}»`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(null)
    }
  }

  const current = pending ?? role
  return (
    <span className={cn('inline-flex items-center gap-2', className)} onClick={(e) => e.stopPropagation()}>
      <Select items={ROLE_ITEMS} value={current} onValueChange={(v) => v && change(v as AccountRole)} disabled={pending !== null}>
        <SelectTrigger size="sm" className="min-w-40" aria-label={`Роль аккаунта ${accountName}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            {ACCOUNT_ROLES.map((r) => (
              <SelectItem key={r} value={r}>
                {ROLE_META[r].label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {pending !== null && <Spinner className="size-3.5" />}
      {withHint && pending === null && <span className="text-xs text-muted-foreground">{ROLE_META[current].hint}</span>}
    </span>
  )
}
