'use client'

import { useMemo, useState } from 'react'
import { CheckCheckIcon, LogOutIcon, ShieldCheckIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, SearchInput, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useExtraChats } from '@/lib/api/hooks'
import { useAccountOptions, useCategoryOptions } from '@/lib/api/options'
import type { ExtraChatView } from '@/lib/api/service'

const TYPE_LABEL: Record<ExtraChatView['type'], string> = { group: 'Группа', supergroup: 'Супергруппа', channel: 'Канал' }
const COLS = 5

export function ExtraChatsPanel() {
  const { data, error, isLoading, mutate } = useExtraChats()
  const accounts = useAccountOptions()
  const categories = useCategoryOptions()
  const [search, setSearch] = useState('')
  const [accountId, setAccountId] = useState<string | undefined>()
  const [onlyNew, setOnlyNew] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [categoryId, setCategoryId] = useState<string | undefined>()
  const [busy, setBusy] = useState<'adopt' | 'leave' | null>(null)
  const [confirmLeave, setConfirmLeave] = useState(false)

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (data ?? []).filter(
      (c) =>
        (!accountId || c.accountId === accountId) &&
        (!onlyNew || c.isNew) &&
        (!s || c.title.toLowerCase().includes(s) || c.username?.toLowerCase().includes(s)),
    )
  }, [data, search, accountId, onlyNew])

  const picked = rows.filter((r) => selected.has(r.chatId)).map((r) => r.chatId)
  const allPicked = rows.length > 0 && picked.length === rows.length

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  async function adopt() {
    setBusy('adopt')
    try {
      const r = await api.adoptExtraChats(picked, categoryId ?? null)
      await revalidate('catalog', 'chats')
      setSelected(new Set())
      toast.success(`Добавлено в каталог: ${r.adopted}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function leave() {
    setBusy('leave')
    try {
      const r = await api.leaveExtraChats(picked)
      await revalidate('catalog', 'chats')
      setSelected(new Set())
      setConfirmLeave(false)
      toast.success(`Выход поставлен в очередь: ${r.queued}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Поиск по названию или @username" className="w-full sm:w-72" />
        <FilterSelect label="Аккаунт" value={accountId} onChange={setAccountId} options={accounts} allLabel="Все аккаунты" />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={onlyNew} onCheckedChange={(v) => setOnlyNew(v === true)} />
          Только добавленные позже
        </label>
      </Toolbar>

      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2.5">
          <span className="text-sm font-medium tabular-nums">Выбрано: {picked.length}</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <FilterSelect label="Категория при добавлении" value={categoryId} onChange={setCategoryId} options={categories} allLabel="Без категории" />
            <Button variant="outline" size="sm" onClick={adopt} disabled={busy !== null}>
              {busy === 'adopt' ? <Spinner /> : <CheckCheckIcon />}
              Оставить и добавить в каталог
            </Button>
            <Button variant="destructive" size="sm" onClick={() => setConfirmLeave(true)} disabled={busy !== null}>
              <LogOutIcon />
              Выйти из чатов
            </Button>
          </div>
        </div>
      )}

      {error ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={() => mutate()} />
        </div>
      ) : !isLoading && rows.length === 0 ? (
        <EmptyState
          icon={ShieldCheckIcon}
          title={data?.length ? 'Ничего не найдено' : 'Лишних чатов нет'}
          description="Здесь появляются чаты, в которых аккаунт состоит, но которых нет в каталоге для этого аккаунта — например, если его добавил посторонний пользователь."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Выбрать все"
                  checked={allPicked}
                  indeterminate={picked.length > 0 && !allPicked}
                  onCheckedChange={(v) => setSelected(v === true ? new Set(rows.map((r) => r.chatId)) : new Set())}
                />
              </TableHead>
              <TableHead>Чат</TableHead>
              <TableHead>Аккаунт</TableHead>
              <TableHead className="hidden md:table-cell">Категория</TableHead>
              <TableHead className="hidden lg:table-cell">В чате с</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && !data ? (
              <TableSkeletonRows cols={COLS} />
            ) : (
              rows.map((c) => (
                <TableRow key={c.chatId} data-state={selected.has(c.chatId) ? 'selected' : undefined}>
                  <TableCell>
                    <Checkbox aria-label={`Выбрать ${c.title}`} checked={selected.has(c.chatId)} onCheckedChange={(v) => toggle(c.chatId, v === true)} />
                  </TableCell>
                  <TableCell className="max-w-72">
                    <div className="flex flex-col gap-0.5">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-medium">{c.title}</span>
                        {c.isNew && <Badge variant="outline">Добавлен позже</Badge>}
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        {TYPE_LABEL[c.type]}
                        {c.username && <Mono className="truncate">@{c.username}</Mono>}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{c.accountName}</TableCell>
                  <TableCell className="hidden text-sm md:table-cell">
                    {c.categoryName ? (
                      <span>
                        {c.categoryName}
                        {c.monitored && <span className="text-muted-foreground"> · отслеживается</span>}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Без категории</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
                    <RelativeTime iso={c.memberSince} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      )}

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title={`Выйти из чатов: ${picked.length}?`}
        description="Аккаунты покинут выбранные чаты. Вернуться можно будет только по ссылке, если она публичная или есть приглашение."
        confirmLabel="Выйти"
        destructive
        onConfirm={leave}
      />
    </div>
  )
}
