'use client'

import { useMemo } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { AccountName } from '@/components/accounts/account-name'
import { useAccounts, useJoinQueue } from '@/lib/api/hooks'
import type { AccountView } from '@/lib/api/service'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'

interface Group {
  key: string
  label: string
  accounts: AccountView[]
}

/** Accounts grouped by work category, with a per-group "select all" and each account's current join queue. */
export function AccountPicker({ value, onChange }: { value: ID[]; onChange: (ids: ID[]) => void }) {
  const { data: accounts } = useAccounts()
  const { data: queue } = useJoinQueue()
  const list = accounts ?? []

  const groups = useMemo<Group[]>(() => {
    const byKey = new Map<string, Group>()
    for (const a of list) {
      const key = a.workCategoryId ?? 'none'
      const g = byKey.get(key) ?? { key, label: a.workCategoryName ?? 'Без категории', accounts: [] }
      g.accounts.push(a)
      byKey.set(key, g)
    }
    return [...byKey.values()].sort((x, y) => (x.key === 'none' ? 1 : y.key === 'none' ? -1 : x.label.localeCompare(y.label, 'ru')))
  }, [list])

  const queueBy = useMemo(() => new Map((queue?.accounts ?? []).map((a) => [a.accountId, a])), [queue])

  if (list.length === 0) return <p className="text-sm text-muted-foreground">Сначала подключите аккаунт Telegram.</p>

  const selected = new Set(value)
  const toggle = (id: ID, on: boolean) => onChange(on ? [...value, id] : value.filter((v) => v !== id))
  const toggleGroup = (g: Group, on: boolean) => {
    const ids = g.accounts.map((a) => a.id)
    onChange(on ? [...new Set([...value, ...ids])] : value.filter((v) => !ids.includes(v)))
  }
  const showHeadings = groups.length > 1 || groups[0]?.key !== 'none'

  return (
    <div className="flex flex-col overflow-hidden rounded-md border">
      <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <span className="tabular">
          Выбрано {selected.size} из {list.length}
        </span>
        <button
          type="button"
          className="font-medium text-foreground hover:underline"
          onClick={() => onChange(selected.size === list.length ? [] : list.map((a) => a.id))}
        >
          {selected.size === list.length ? 'Снять все' : 'Выбрать все'}
        </button>
      </div>
      <div className="flex max-h-64 flex-col overflow-y-auto p-1">
        {groups.map((g) => {
          const picked = g.accounts.filter((a) => selected.has(a.id)).length
          return (
            <div key={g.key} className="flex flex-col">
              {showHeadings && (
                <label className="flex cursor-pointer items-center gap-2.5 px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  <Checkbox
                    checked={picked === g.accounts.length}
                    indeterminate={picked > 0 && picked < g.accounts.length}
                    onCheckedChange={(c) => toggleGroup(g, c === true)}
                    aria-label={`Выбрать все аккаунты: ${g.label}`}
                  />
                  <span className="flex-1 truncate">{g.label}</span>
                  <span className="tabular">{g.accounts.length}</span>
                </label>
              )}
              {g.accounts.map((a) => {
                const q = queueBy.get(a.id)
                const queued = q?.queued ?? 0
                return (
                  <label
                    key={a.id}
                    className={cn('flex cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5 text-sm hover:bg-muted', showHeadings && 'pl-6')}
                  >
                    <Checkbox checked={selected.has(a.id)} onCheckedChange={(c) => toggle(a.id, c === true)} />
                    <AccountName name={a.displayName} className="flex-1" />
                    {!a.hasSession && <span className="shrink-0 text-xs text-warning">не авторизован</span>}
                    {queued > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular">в очереди {queued}</span>}
                    {q && (
                      <span className={cn('w-24 shrink-0 text-right text-xs tabular', q.freeSeats === 0 ? 'text-destructive' : 'text-muted-foreground')}>
                        {q.freeSeats === 0 ? 'мест нет' : `свободно ${q.freeSeats}`}
                      </span>
                    )}
                  </label>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
