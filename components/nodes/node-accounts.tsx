'use client'

import { useMemo, useState } from 'react'
import { ArrowRightLeftIcon, BrushCleaningIcon, ShuffleIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { PlainSelect } from '@/components/shared/plain-select'
import { StatusBadge } from '@/components/shared/status-badge'
import type { NodesOverview } from '@/lib/api/nodes'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { accountStatusMeta } from '@/lib/labels'
import { useAccess } from '@/lib/use-access'

const PRIMARY = '__primary'
const ALL = '__all'

export function NodeAccounts({ data }: { data: NodesOverview | undefined }) {
  const { can } = useAccess()
  const canEdit = can('accounts', 'edit')
  const [filter, setFilter] = useState(ALL)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState(PRIMARY)
  const [busy, setBusy] = useState<'move' | 'distribute' | null>(null)
  const [cleanTarget, setCleanTarget] = useState<'selected' | 'all' | null>(null)

  const nodeTitle = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n.title])), [data])
  const placeItems = useMemo(
    () => [{ value: PRIMARY, label: 'Основной сервер' }, ...(data?.nodes ?? []).map((n) => ({ value: n.id, label: `${n.title}${n.online ? '' : ' (нет связи)'}` }))],
    [data],
  )
  const filterItems = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of data?.accounts ?? []) counts.set(a.nodeId ?? PRIMARY, (counts.get(a.nodeId ?? PRIMARY) ?? 0) + 1)
    return [
      { value: ALL, label: `Все серверы · ${data?.accounts.length ?? 0}` },
      ...placeItems.map((p) => ({ ...p, label: `${p.label} · ${counts.get(p.value) ?? 0}` })),
    ]
  }, [data, placeItems])

  // Sorted by name only, so a moved account stays in place and its server cell visibly changes.
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (data?.accounts ?? [])
      .filter((a) => {
        if (filter === PRIMARY && a.nodeId) return false
        if (filter !== ALL && filter !== PRIMARY && a.nodeId !== filter) return false
        if (!s) return true
        return a.displayName.toLowerCase().includes(s) || (a.username ?? '').toLowerCase().includes(s) || a.phoneMasked.includes(s)
      })
      .sort((x, y) => (x.displayName || x.phoneMasked).localeCompare(y.displayName || y.phoneMasked, 'ru'))
  }, [data, filter, search])

  // Only rows the admin can currently see are moved, so a selection hidden by the filter or search never moves silently.
  const selectedIds = useMemo(() => rows.filter((r) => selected.has(r.id)).map((r) => r.id), [rows, selected])

  const allVisibleSelected = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const toggleAll = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      for (const r of rows) (on ? next.add(r.id) : next.delete(r.id))
      return next
    })
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const move = async () => {
    setBusy('move')
    try {
      const { moved } = await api.assignAccountsToNode({ accountIds: selectedIds, nodeId: target === PRIMARY ? null : target })
      toast.success(moved ? `Перенесено аккаунтов: ${moved}. Новый сервер подключит их примерно через минуту.` : 'Аккаунты уже на этом сервере')
      setSelected(new Set())
      await revalidate('nodes')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const distribute = async () => {
    setBusy('distribute')
    try {
      const r = await api.distributeAccounts()
      const parts = Object.entries(r.perNode).map(([id, n]) => `${nodeTitle.get(id) ?? id}: ${n}`)
      if (r.moved === 0) toast.info(r.left ? `Нет места: лимиты нод заполнены, осталось ${r.left}` : 'Все авторизованные аккаунты уже на нодах')
      else toast.success(`Распределено ${r.moved} (${parts.join(', ')})${r.left ? `, без места осталось ${r.left}` : ''}`)
      await revalidate('nodes')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const nodeAccountsTotal = (data?.accounts ?? []).filter((a) => a.nodeId && a.authorized).length
  const selectedOnNodes = rows.filter((r) => selected.has(r.id) && r.nodeId).length
  const cleanup = data?.cleanup
  const cleaningNow = (cleanup?.pending ?? 0) + (cleanup?.running ?? 0)

  const clean = async () => {
    if (!cleanTarget) return
    try {
      const r = await api.cleanAccounts(cleanTarget === 'all' ? { allOnNodes: true } : { accountIds: selectedIds })
      toast.success(
        r.queued
          ? `В очередь поставлено аккаунтов: ${r.queued}. Чистка идёт в фоне на сервере, страницу можно закрыть.`
          : 'Нечего чистить: аккаунты уже в очереди или не на нодах',
      )
      setSelected(new Set())
      await revalidate('nodes')
    } catch (err) {
      toast.error(errorMessage(err))
      throw err
    }
  }

  return (
    <Section
      title="Аккаунты по серверам"
      description="При переносе аккаунт около минуты никто не трогает: прежний сервер успевает отключить сессию, и она не работает с двух IP сразу"
      actions={
        canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setCleanTarget('all')} disabled={!!busy || nodeAccountsTotal === 0}>
              <BrushCleaningIcon data-icon="inline-start" />
              Очистить все на нодах
            </Button>
            <Button size="sm" variant="outline" onClick={distribute} disabled={!!busy || !data?.nodes.some((n) => n.online)}>
              {busy === 'distribute' ? <Spinner data-icon="inline-start" /> : <ShuffleIcon data-icon="inline-start" />}
              Распределить с основного
            </Button>
          </div>
        )
      }
    >
      {cleanup && (cleaningNow > 0 || cleanup.done > 0 || cleanup.failed > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/30 px-3 py-2 text-xs" role="status">
          <span className="font-medium">Очистка аккаунтов на нодах (сутки)</span>
          <span className="tabular-nums">В очереди: {formatNumber(cleanup.pending)}</span>
          <span className="tabular-nums">Идёт: {formatNumber(cleanup.running)}</span>
          <span className="tabular-nums">Готово: {formatNumber(cleanup.done)}</span>
          {cleanup.failed > 0 && <span className="tabular-nums text-destructive">Ошибок: {formatNumber(cleanup.failed)}</span>}
        </div>
      )}
      <div className="flex flex-col gap-3 border-b p-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row">
          <PlainSelect
            ariaLabel="Фильтр по серверу"
            className="sm:w-56"
            value={filter}
            onChange={setFilter}
            items={filterItems}
          />
          <Input placeholder="Имя, @username или телефон" aria-label="Поиск аккаунта" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:w-64" />
        </div>
        {canEdit && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <span className="text-xs text-muted-foreground tabular-nums">Выбрано: {formatNumber(selectedIds.length)}</span>
            <PlainSelect ariaLabel="Куда перенести" className="sm:w-52" value={target} onChange={setTarget} items={placeItems} />
            <Button size="sm" onClick={move} disabled={selectedIds.length === 0 || !!busy}>
              {busy === 'move' ? <Spinner data-icon="inline-start" /> : <ArrowRightLeftIcon data-icon="inline-start" />}
              Перенести
            </Button>
            <Button size="sm" variant="outline" onClick={() => setCleanTarget('selected')} disabled={selectedOnNodes === 0 || !!busy}>
              <BrushCleaningIcon data-icon="inline-start" />
              Очистить
            </Button>
          </div>
        )}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            {canEdit && (
              <TableHead className="w-10">
                <Checkbox checked={allVisibleSelected} onCheckedChange={(v) => toggleAll(!!v)} aria-label="Выбрать все видимые" />
              </TableHead>
            )}
            <TableHead>Аккаунт</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead>Сервер</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!data ? (
            <TableSkeletonRows cols={canEdit ? 4 : 3} rows={6} />
          ) : rows.length === 0 ? (
            <TableEmptyRow cols={canEdit ? 4 : 3}>Аккаунтов не найдено</TableEmptyRow>
          ) : (
            rows.map((a) => (
              <TableRow key={a.id} data-state={selected.has(a.id) ? 'selected' : undefined}>
                {canEdit && (
                  <TableCell>
                    <Checkbox checked={selected.has(a.id)} onCheckedChange={(v) => toggle(a.id, !!v)} aria-label={`Выбрать ${a.displayName}`} />
                  </TableCell>
                )}
                <TableCell>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{a.displayName || a.phoneMasked}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {a.username ? `@${a.username} · ` : ''}
                      {a.phoneMasked}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <StatusBadge meta={accountStatusMeta[a.status] ?? { label: a.status, tone: 'neutral' }} />
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm">{a.nodeId ? (nodeTitle.get(a.nodeId) ?? a.nodeId) : 'Основной'}</span>
                    {a.moving && <Badge variant="secondary">переезжает</Badge>}
                    {a.cleaning && <Badge variant="secondary">очищается</Badge>}
                    {a.hasOwnProxy && <Badge variant="outline">свой прокси</Badge>}
                    {!a.authorized && <Badge variant="outline">без сессии</Badge>}
                  </div>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      <ConfirmDialog
        open={!!cleanTarget}
        onOpenChange={(o) => !o && setCleanTarget(null)}
        title={cleanTarget === 'all' ? 'Очистить все аккаунты на нодах?' : 'Очистить выбранные аккаунты?'}
        description={
          cleanTarget === 'all'
            ? `Аккаунты на нодах (${formatNumber(nodeAccountsTotal)}) выйдут из всех чатов, каналов и диалогов. Чистка идёт в фоне на сервере, без ожидания на этой странице. Сами аккаунты останутся в панели. Аккаунты основного сервера не затрагиваются.`
            : `Выбранные аккаунты на нодах (${formatNumber(selectedOnNodes)}) выйдут из всех чатов, каналов и диалогов. Аккаунты основного сервера пропускаются. Отменить это нельзя.`
        }
        confirmLabel="Очистить"
        destructive
        onConfirm={clean}
      />
    </Section>
  )
}
