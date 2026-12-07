'use client'

import Link from 'next/link'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldDescription, FieldError } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import type { AccountView } from '@/lib/api/service'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'

export function CategoryAccountsPicker({
  id,
  title,
  description,
  accounts,
  value,
  onChange,
  otherRole,
  emptyHint,
  error,
  note,
}: {
  id: string
  title: string
  description: string
  accounts: AccountView[] | undefined
  value: ID[]
  onChange: (ids: ID[]) => void
  /** IDs taken by the other role. Roles are exclusive: those accounts cannot be picked here. */
  otherRole?: { ids: ID[]; label: string }
  emptyHint: string
  error?: string
  /** Extra per-account note on the right, e.g. today's usage. */
  note?: (account: AccountView) => React.ReactNode
}) {
  const taken = (accountId: ID) => !!otherRole?.ids.includes(accountId)
  const toggle = (accountId: ID, on: boolean) => onChange(on ? [...value, accountId] : value.filter((v) => v !== accountId))
  const allIds = accounts?.filter((a) => !taken(a.id)).map((a) => a.id) ?? []
  const allOn = allIds.length > 0 && allIds.every((x) => value.includes(x))

  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={`${id}-desc`}>
      <div className="flex items-baseline justify-between gap-2">
        <legend className="text-sm font-medium">{title}</legend>
        <span className="text-xs tabular-nums text-muted-foreground">{value.length ? `Выбрано: ${value.length}` : 'Не выбраны'}</span>
      </div>
      <FieldDescription id={`${id}-desc`}>{description}</FieldDescription>

      {!accounts ? (
        <Skeleton className="h-28 w-full" />
      ) : accounts.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          Аккаунтов пока нет.{' '}
          <Link href="/accounts" className="underline underline-offset-2">
            Добавить аккаунт
          </Link>
        </p>
      ) : (
        <div className={cn('flex flex-col rounded-md border', error && 'border-destructive')}>
          <label className="flex cursor-pointer items-center gap-3 border-b bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <Checkbox checked={allOn} onCheckedChange={(v) => onChange(v ? allIds : [])} aria-label={`${title}: выбрать все`} />
            Все аккаунты
          </label>
          <ul className="flex max-h-64 flex-col divide-y overflow-y-auto">
            {accounts.map((a) => {
              const checked = value.includes(a.id)
              const inactive = a.status !== 'active'
              const busy = taken(a.id) && !checked
              return (
                <li key={a.id}>
                  <label className={cn('flex items-center gap-3 px-3 py-2', busy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-muted/40')}>
                    <Checkbox checked={checked} disabled={busy} onCheckedChange={(v) => toggle(a.id, !!v)} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{a.displayName}</span>
                      <span className="truncate text-xs text-muted-foreground">{a.username ? `@${a.username}` : a.phoneMasked}</span>
                    </span>
                    {note?.(a)}
                    {taken(a.id) ? (
                      <span className={cn('shrink-0 text-xs', checked ? 'text-destructive' : 'text-muted-foreground')}>
                        {checked ? `уже ${otherRole!.label} — снимите в одном из списков` : `уже ${otherRole!.label}`}
                      </span>
                    ) : (
                      inactive && <span className="shrink-0 text-xs text-warning">не активен</span>
                    )}
                  </label>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {error ? <FieldError>{error}</FieldError> : value.length === 0 && accounts?.length ? <p className="text-xs text-muted-foreground">{emptyHint}</p> : null}
    </fieldset>
  )
}
