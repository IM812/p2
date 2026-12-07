'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ROLE_META } from '@/components/accounts/account-role-select'
import { api, errorMessage, revalidate, useAccounts } from '@/lib/api/hooks'
import type { RepostSource } from '@/lib/api/repost'
import { formatNumber } from '@/lib/format'

/** Roles that ran the fund's channels; offered first. */
const PREFERRED = new Set(['neurocommenter', 'spammer'])

export function AccountsDialog({ source, open, onOpenChange }: { source: RepostSource; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data: accounts } = useAccounts()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [pending, setPending] = useState(false)

  const members = useMemo(() => new Set(source.members.map((m) => m.accountId)), [source])
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (accounts ?? [])
      .filter((a) => a.status === 'active' && a.hasSession && !members.has(a.id))
      .filter((a) => !s || a.displayName.toLowerCase().includes(s) || (a.username ?? '').toLowerCase().includes(s))
      .sort((x, y) => Number(PREFERRED.has(y.role)) - Number(PREFERRED.has(x.role)) || x.displayName.localeCompare(y.displayName, 'ru'))
  }, [accounts, members, search])

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  async function submit() {
    setPending(true)
    try {
      const r = await api.setRepostAccounts(source.id, { add: [...selected] })
      await revalidate('repost-sources')
      toast.success(`Добавлено аккаунтов: ${formatNumber(r.added)}`, { description: 'Воркер найдёт их каналы в ближайшие минуты.' })
      onOpenChange(false)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="flex max-h-[88svh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Аккаунты для @{source.username}</DialogTitle>
          <DialogDescription>Каждый выбранный аккаунт будет пересылать новые посты к себе в канал «{source.channelTitle}».</DialogDescription>
        </DialogHeader>
        <Input placeholder="Имя или @username" aria-label="Поиск аккаунта" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1" aria-label="Доступные аккаунты">
          {!accounts ? (
            <li className="flex justify-center py-8">
              <Spinner />
            </li>
          ) : rows.length === 0 ? (
            <li className="py-8 text-center text-sm text-muted-foreground">Свободных активных аккаунтов нет</li>
          ) : (
            rows.map((a) => {
              const id = `ra-${a.id}`
              return (
                <li key={a.id}>
                  <label htmlFor={id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60">
                    <Checkbox id={id} checked={selected.has(a.id)} onCheckedChange={(v) => toggle(a.id, !!v)} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm font-medium">{a.displayName || a.phoneMasked}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {a.username ? `@${a.username} · ` : ''}
                        {ROLE_META[a.role]?.label ?? a.role}
                        {a.workCategoryName ? ` · ${a.workCategoryName}` : ''}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })
          )}
        </ul>
        <DialogFooter className="items-center">
          <span className="mr-auto text-xs text-muted-foreground tabular-nums">Выбрано: {formatNumber(selected.size)}</span>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            Отмена
          </Button>
          <Button type="button" onClick={submit} disabled={pending || selected.size === 0}>
            {pending && <Spinner data-icon="inline-start" />}
            Добавить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
