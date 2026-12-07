'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ScrollTextIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { DetailList, JsonView, Mono } from '@/components/shared/primitives'
import { StatusBadge, StatusDot } from '@/components/shared/status-badge'
import { FilterChip, FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { useEvents } from '@/lib/api/hooks'
import { useAccountOptions, useCategoryOptions } from '@/lib/api/options'
import type { EventQuery } from '@/lib/api/service'
import { formatDateTime, formatShortDateTime } from '@/lib/format'
import { eventLevelMeta, eventTypeLabel } from '@/lib/labels'
import type { EventLevel, EventType, ID } from '@/lib/types'
import { useSyncUrl } from '@/lib/url-state'
import { cn } from '@/lib/utils'
import { humanizeError } from "@/lib/error-explain"

const TYPE_OPTIONS = (Object.keys(eventTypeLabel) as EventType[]).map((t) => ({ value: t, label: eventTypeLabel[t] }))
const LEVEL_OPTIONS = (Object.keys(eventLevelMeta) as EventLevel[]).map((l) => ({ value: l, label: eventLevelMeta[l].label }))
const PERIOD_OPTIONS = [
  { value: 'today', label: 'Сегодня' },
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
]

function EventSheet({ eventId, onClose }: { eventId: ID | null; onClose: () => void }) {
  const { data, error } = useEvents(eventId ? { id: eventId, pageSize: 1 } : null)
  const e = data?.items[0]
  const loaded = e && e.id === eventId
  return (
    <Sheet open={eventId !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle className="pr-8">{loaded ? eventTypeLabel[e.type] : 'Событие'}</SheetTitle>
          <SheetDescription>{loaded ? formatDateTime(e.at) : ' '}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-5 p-5">
          {error && <ErrorState error={error} />}
          {!loaded && !error && data?.items.length === 0 && (
            <p className="text-sm text-muted-foreground">Событие не найдено. Возможно, оно удалено по сроку хранения.</p>
          )}
          {!loaded && !error && !data && <Skeleton className="h-40 w-full" />}
          {loaded && (
            <>
              <p className="text-sm text-pretty">{humanizeError(e.summary)}</p>
              <DetailList
                items={[
                  { label: 'Уровень', value: <StatusBadge meta={eventLevelMeta[e.level]} /> },
                  { label: 'Идентификатор', value: <Mono className="text-foreground">{e.id}</Mono> },
                  {
                    label: 'Аккаунт',
                    value: e.accountId ? <Link className="text-primary hover:underline" href={`/accounts/${e.accountId}`}>{e.accountName}</Link> : '—',
                  },
                  { label: 'Чат', value: e.chatId && e.chatTitle ? <Link className="text-primary hover:underline" href={`/chats?open=${e.chatId}`}>{e.chatTitle}</Link> : '—' },
                  {
                    label: 'Категория',
                    value: e.categoryId && e.categoryName ? <Link className="text-primary hover:underline" href={`/categories/${e.categoryId}`}>{e.categoryName}</Link> : '—',
                  },
                  {
                    label: 'Сообщение',
                    value: e.messageId ? <Link className="text-primary hover:underline" href={`/applications/${e.messageId}`}>Открыть обработку</Link> : '—',
                  },
                ]}
              />
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted-foreground">Технические подробности</span>
                {e.details ? <JsonView value={e.details} /> : <p className="text-sm text-muted-foreground">Дополнительных данных нет.</p>}
              </div>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

export interface EventsTableState {
  search?: string
  level?: EventLevel
  type?: EventType
  accountId?: ID
  categoryId?: ID
  chatId?: ID
  period: EventQuery['period']
  page: number
  pageSize: number
  openEvent?: ID
}

export function EventsTable({
  initial,
  fixed,
  syncUrl = false,
}: {
  initial?: Partial<EventsTableState>
  fixed?: { accountId?: ID; categoryId?: ID; chatId?: ID; messageId?: ID }
  syncUrl?: boolean
}) {
  const [state, setState] = useState<EventsTableState>({ period: 'all', page: 1, pageSize: 50, ...initial })
  const [openEvent, setOpenEvent] = useState<ID | null>(initial?.openEvent ?? null)
  const accountOptions = useAccountOptions()
  const categoryOptions = useCategoryOptions()

  const query: EventQuery = {
    search: state.search,
    level: state.level,
    type: state.type,
    accountId: fixed?.accountId ?? state.accountId,
    categoryId: fixed?.categoryId ?? state.categoryId,
    chatId: fixed?.chatId ?? state.chatId,
    messageId: fixed?.messageId,
    period: state.period,
    page: state.page,
    pageSize: state.pageSize,
  }
  const { data, error, isLoading, mutate } = useEvents(query)

  useSyncUrl(
    {
      q: state.search,
      level: state.level,
      type: state.type,
      account: state.accountId,
      category: state.categoryId,
      chat: state.chatId,
      period: state.period === 'all' ? undefined : state.period,
      page: state.page === 1 ? undefined : state.page,
      event: openEvent ?? undefined,
    },
    syncUrl,
  )

  const update = (patch: Partial<EventsTableState>) => setState((s) => ({ ...s, page: 1, ...patch }))
  const hasFilters = Boolean(
    state.search || state.level || state.type || state.period !== 'all' || (!fixed?.accountId && state.accountId) || (!fixed?.categoryId && state.categoryId) || (!fixed?.chatId && state.chatId),
  )
  const reset = () => update({ search: undefined, level: undefined, type: undefined, accountId: undefined, categoryId: undefined, chatId: undefined, period: 'all' })
  const cols = 6

  return (
    <div className="flex min-w-0 flex-col">
      <Toolbar>
        <SearchInput value={state.search ?? ''} onChange={(v) => update({ search: v || undefined })} placeholder="Описание или код ошибки" />
        <FilterSelect label="Уровень" allLabel="Все уровни" value={state.level} onChange={(v) => update({ level: v as EventLevel | undefined })} options={LEVEL_OPTIONS} className="min-w-32" />
        <FilterSelect label="Тип события" allLabel="Все типы" value={state.type} onChange={(v) => update({ type: v as EventType | undefined })} options={TYPE_OPTIONS} />
        {!fixed?.accountId && (
          <FilterSelect label="Аккаунт" allLabel="Все аккаунты" value={state.accountId} onChange={(v) => update({ accountId: v })} options={accountOptions} />
        )}
        {!fixed?.categoryId && (
          <FilterSelect label="Категория" allLabel="Все категории" value={state.categoryId} onChange={(v) => update({ categoryId: v })} options={categoryOptions} />
        )}
        <FilterSelect label="Период" allLabel="За всё время" value={state.period === 'all' ? undefined : state.period} onChange={(v) => update({ period: (v as EventQuery['period']) ?? 'all' })} options={PERIOD_OPTIONS} className="min-w-32" />
        {!fixed?.chatId && state.chatId && <FilterChip label="Фильтр по чату" onClear={() => update({ chatId: undefined })} />}
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={reset}>
            Сбросить
          </Button>
        )}
      </Toolbar>

      {error && (
        <div className="p-3">
          <ErrorState error={error} onRetry={() => mutate()} />
        </div>
      )}

      <Table className="text-[13px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="hidden w-32 pl-3 sm:table-cell">Время</TableHead>
            <TableHead className="hidden w-36 sm:table-cell">Уровень</TableHead>
            <TableHead className="hidden md:table-cell">Тип</TableHead>
            <TableHead className="max-sm:pl-3">Описание</TableHead>
            {!fixed?.accountId && <TableHead className="hidden lg:table-cell">Аккаунт</TableHead>}
            <TableHead className="hidden pr-3 xl:table-cell">Чат / категория</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data && <TableSkeletonRows cols={cols} rows={12} />}
          {data && data.items.length === 0 && (
            <TableEmptyRow cols={cols}>
              <EmptyState
                icon={ScrollTextIcon}
                title={hasFilters ? 'Событий не найдено' : 'Журнал пуст'}
                description={hasFilters ? 'Расширьте период или сбросьте фильтры.' : 'События появятся после подключения аккаунтов и начала обработки сообщений.'}
                action={hasFilters ? <Button size="sm" variant="outline" onClick={reset}>Сбросить фильтры</Button> : undefined}
              />
            </TableEmptyRow>
          )}
          {data?.items.map((e) => (
            <TableRow
              key={e.id}
              className={cn('cursor-pointer', e.level === 'error' && 'bg-danger-soft/40 hover:bg-danger-soft/70')}
              onClick={() => setOpenEvent(e.id)}
            >
              <TableCell className="hidden pl-3 font-mono text-xs whitespace-nowrap text-muted-foreground sm:table-cell">{formatShortDateTime(e.at)}</TableCell>
              <TableCell className="hidden sm:table-cell">
                <span className="inline-flex items-center gap-1.5 text-xs">
                  <StatusDot tone={eventLevelMeta[e.level].tone} />
                  {eventLevelMeta[e.level].label}
                </span>
              </TableCell>
              <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{eventTypeLabel[e.type]}</TableCell>
              <TableCell className="max-w-0 max-sm:w-full max-sm:px-3 sm:min-w-60">
                <button type="button" className="w-full text-left outline-none focus-visible:underline max-sm:line-clamp-2 max-sm:whitespace-normal sm:truncate" onClick={(ev) => { ev.stopPropagation(); setOpenEvent(e.id) }}>
                  {humanizeError(e.summary)}
                </button>
                <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground sm:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone={eventLevelMeta[e.level].tone} />
                    {eventLevelMeta[e.level].label}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{formatShortDateTime(e.at)}</span>
                </span>
              </TableCell>
              {!fixed?.accountId && <TableCell className="hidden max-w-40 truncate lg:table-cell">{e.accountName ?? <span className="text-muted-foreground">Система</span>}</TableCell>}
              <TableCell className="hidden max-w-48 truncate pr-3 text-muted-foreground xl:table-cell">{e.chatTitle ?? e.categoryName ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data && data.total > 0 && (
        <TablePagination
          page={data.page}
          pageSize={data.pageSize}
          total={data.total}
          onPageChange={(page) => setState((s) => ({ ...s, page }))}
          onPageSizeChange={(pageSize) => update({ pageSize })}
          pageSizes={[50, 100, 200]}
        />
      )}
      <EventSheet eventId={openEvent} onClose={() => setOpenEvent(null)} />
    </div>
  )
}
