'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { InboxIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterChip, FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { useChat, useMessages } from '@/lib/api/hooks'
import { useAccountOptions, useCategoryOptions } from '@/lib/api/options'
import type { MessageQuery } from '@/lib/api/service'
import { applicationStatusMeta, destinationMeta, outcomeMeta } from '@/lib/labels'
import type { ApplicationStatus, Destination, ID, MessageOutcome } from '@/lib/types'
import { useSyncUrl } from '@/lib/url-state'

export type DateRange = 'today' | '7d' | '30d' | 'all' | 'custom'

export interface MessagesTableState {
  view: 'applications' | 'all'
  search?: string
  categoryId?: ID
  accountId?: ID
  chatId?: ID
  destination?: Destination
  outcome?: MessageOutcome
  applicationStatus?: ApplicationStatus
  range: DateRange
  from?: string
  to?: string
  page: number
  pageSize: number
}

function rangeToDates(state: MessagesTableState): { from?: string; to?: string } {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  if (state.range === 'today') return { from: d.toISOString() }
  if (state.range === '7d') return { from: new Date(d.getTime() - 6 * 86_400_000).toISOString() }
  if (state.range === '30d') return { from: new Date(d.getTime() - 29 * 86_400_000).toISOString() }
  if (state.range === 'custom') {
    return {
      from: state.from ? new Date(`${state.from}T00:00:00`).toISOString() : undefined,
      to: state.to ? new Date(`${state.to}T23:59:59`).toISOString() : undefined,
    }
  }
  return {}
}

const RANGE_OPTIONS = [
  { value: 'today', label: 'Сегодня' },
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
  { value: 'custom', label: 'Свой период' },
]

function ChatFilterChip({ chatId, onClear }: { chatId: ID; onClear: () => void }) {
  const { data } = useChat(chatId)
  return <FilterChip label={`Чат: ${data?.title ?? '…'}`} onClear={onClear} />
}

export function MessagesTable({
  initial,
  fixed,
  syncUrl = false,
  allowViewSwitch = true,
}: {
  initial?: Partial<MessagesTableState>
  fixed?: { accountId?: ID; categoryId?: ID; chatId?: ID }
  syncUrl?: boolean
  allowViewSwitch?: boolean
}) {
  const router = useRouter()
  const [state, setState] = useState<MessagesTableState>({ view: 'applications', range: 'all', page: 1, pageSize: 25, ...initial })
  const accountOptions = useAccountOptions()
  const categoryOptions = useCategoryOptions()

  const query: MessageQuery = useMemo(
    () => ({
      search: state.search,
      categoryId: fixed?.categoryId ?? state.categoryId,
      accountId: fixed?.accountId ?? state.accountId,
      chatId: fixed?.chatId ?? state.chatId,
      destination: state.destination,
      outcome: state.view === 'all' ? state.outcome : undefined,
      applicationStatus: state.view === 'applications' ? state.applicationStatus : undefined,
      onlyApplications: state.view === 'applications',
      ...rangeToDates(state),
      page: state.page,
      pageSize: state.pageSize,
    }),
    [state, fixed],
  )
  const { data, error, isLoading, mutate } = useMessages(query)

  useSyncUrl(
    {
      view: state.view === 'applications' ? undefined : state.view,
      q: state.search,
      category: state.categoryId,
      account: state.accountId,
      chat: state.chatId,
      route: state.destination,
      outcome: state.view === 'all' ? state.outcome : undefined,
      status: state.view === 'applications' ? state.applicationStatus : undefined,
      range: state.range === 'all' ? undefined : state.range,
      from: state.range === 'custom' ? state.from : undefined,
      to: state.range === 'custom' ? state.to : undefined,
      page: state.page === 1 ? undefined : state.page,
    },
    syncUrl,
  )

  const update = (patch: Partial<MessagesTableState>) => setState((s) => ({ ...s, page: 1, ...patch }))
  const hasFilters = Boolean(
    state.search || state.destination || state.outcome || state.applicationStatus || state.range !== 'all' ||
      (!fixed?.categoryId && state.categoryId) || (!fixed?.accountId && state.accountId) || (!fixed?.chatId && state.chatId),
  )
  const reset = () =>
    update({ search: undefined, destination: undefined, outcome: undefined, applicationStatus: undefined, range: 'all', from: undefined, to: undefined, categoryId: undefined, accountId: undefined, chatId: undefined })

  const isApps = state.view === 'applications'
  const cols = 6

  return (
    <div className="flex min-w-0 flex-col">
      <Toolbar>
        {allowViewSwitch && (
          <ToggleGroup
            value={[state.view]}
            onValueChange={(v) => v[0] && update({ view: v[0] as MessagesTableState['view'], outcome: undefined, applicationStatus: undefined })}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="Что показывать"
          >
            <ToggleGroupItem value="applications" className="px-2.5 text-xs">Заявки</ToggleGroupItem>
            <ToggleGroupItem value="all" className="px-2.5 text-xs">Все входящие</ToggleGroupItem>
          </ToggleGroup>
        )}
        <SearchInput value={state.search ?? ''} onChange={(v) => update({ search: v || undefined })} placeholder="Текст сообщения или автор" />
        {!fixed?.categoryId && (
          <FilterSelect label="Категория" allLabel="Все категории" value={state.categoryId} onChange={(v) => update({ categoryId: v })} options={categoryOptions} />
        )}
        {!fixed?.accountId && (
          <FilterSelect label="Аккаунт" allLabel="Все аккаунты" value={state.accountId} onChange={(v) => update({ accountId: v })} options={accountOptions} />
        )}
        <FilterSelect
          label="Маршрут"
          allLabel="Любой маршрут"
          value={state.destination}
          onChange={(v) => update({ destination: v as Destination | undefined })}
          options={[
            { value: 'private', label: destinationMeta.private.label },
            { value: 'chat', label: destinationMeta.chat.label },
          ]}
        />
        {isApps ? (
          <FilterSelect
            label="Статус заявки"
            allLabel="Все статусы"
            value={state.applicationStatus}
            onChange={(v) => update({ applicationStatus: v as ApplicationStatus | undefined })}
            options={(Object.keys(applicationStatusMeta) as ApplicationStatus[]).map((s) => ({ value: s, label: applicationStatusMeta[s].label }))}
          />
        ) : (
          <FilterSelect
            label="Результат обработки"
            allLabel="Любой результат"
            value={state.outcome}
            onChange={(v) => update({ outcome: v as MessageOutcome | undefined })}
            options={(Object.keys(outcomeMeta) as MessageOutcome[]).map((s) => ({ value: s, label: outcomeMeta[s].label }))}
          />
        )}
        <FilterSelect label="Период" allLabel="За всё время" value={state.range === 'all' ? undefined : state.range} onChange={(v) => update({ range: (v as DateRange) ?? 'all' })} options={RANGE_OPTIONS} className="min-w-32" />
        {state.range === 'custom' && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <label className="sr-only" htmlFor="msg-from">Дата начала</label>
            <Input id="msg-from" type="date" value={state.from ?? ''} max={state.to} onChange={(e) => update({ from: e.target.value || undefined })} className="h-7 w-36 text-xs" />
            —
            <label className="sr-only" htmlFor="msg-to">Дата окончания</label>
            <Input id="msg-to" type="date" value={state.to ?? ''} min={state.from} onChange={(e) => update({ to: e.target.value || undefined })} className="h-7 w-36 text-xs" />
          </span>
        )}
        {!fixed?.chatId && state.chatId && <ChatFilterChip chatId={state.chatId} onClear={() => update({ chatId: undefined })} />}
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
            <TableHead className="pl-3">Сообщение</TableHead>
            <TableHead className="hidden md:table-cell">Источник</TableHead>
            {!fixed?.categoryId && <TableHead className="hidden lg:table-cell">Категория</TableHead>}
            <TableHead className="hidden sm:table-cell">{isApps ? 'Статус' : 'Результат'}</TableHead>
            <TableHead className="hidden md:table-cell">Маршрут</TableHead>
            <TableHead className="hidden pr-3 text-right sm:table-cell">Получено</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data && <TableSkeletonRows cols={cols} rows={10} />}
          {data && data.items.length === 0 && (
            <TableEmptyRow cols={cols}>
              <EmptyState
                icon={InboxIcon}
                title={hasFilters ? 'Ничего не найдено' : isApps ? 'Заявок пока нет' : 'Сообщений пока нет'}
                description={
                  hasFilters
                    ? 'Измените условия поиска или сбросьте фильтры.'
                    : isApps
                      ? 'Заявка создаётся, когда сообщение проходит фильтрацию и обе AI-проверки. Проверьте, что у категорий есть активные чаты и правила.'
                      : 'Сообщения появятся, когда активные аккаунты начнут получать их из чатов.'
                }
                action={
                  hasFilters ? (
                    <Button size="sm" variant="outline" onClick={reset}>Сбросить фильтры</Button>
                  ) : (
                    <Button size="sm" variant="outline" render={<Link href="/categories" />} nativeButton={false}>Перейти к категориям</Button>
                  )
                }
              />
            </TableEmptyRow>
          )}
          {data?.items.map(({ message: m, application, chat, account, category }) => (
            <TableRow key={m.id} className="cursor-pointer" onClick={() => router.push(`/applications/${m.id}`)}>
              <TableCell className="max-w-0 pl-3 max-sm:w-full max-sm:pr-3 sm:w-[44%] sm:min-w-56">
                <Link href={`/applications/${m.id}`} className="flex flex-col gap-0.5 outline-none focus-visible:underline" onClick={(e) => e.stopPropagation()}>
                  <span className="line-clamp-2 whitespace-normal">{m.text}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {m.authorName}
                    {m.authorUsername ? ` · @${m.authorUsername}` : ''}
                  </span>
                </Link>
                <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                  {isApps && application ? (
                    <StatusBadge meta={applicationStatusMeta[application.status]} />
                  ) : (
                    <StatusBadge meta={outcomeMeta[m.result.outcome]} />
                  )}
                  <span className="max-w-40 truncate">{chat.title}</span>
                  <span aria-hidden="true">·</span>
                  <RelativeTime iso={m.receivedAt} />
                </span>
              </TableCell>
              <TableCell className="hidden max-w-52 md:table-cell">
                <span className="flex flex-col">
                  <span className="truncate">{chat.title}</span>
                  <span className="truncate text-xs text-muted-foreground">{account.displayName}</span>
                </span>
              </TableCell>
              {!fixed?.categoryId && <TableCell className="hidden max-w-40 truncate lg:table-cell">{category.name}</TableCell>}
              <TableCell className="hidden sm:table-cell">
                {isApps && application ? (
                  <StatusBadge meta={applicationStatusMeta[application.status]} />
                ) : (
                  <StatusBadge meta={outcomeMeta[m.result.outcome]} />
                )}
              </TableCell>
              <TableCell className="hidden md:table-cell">
                {m.result.ai2 ? destinationMeta[m.result.ai2.destination].label : <span className="text-muted-foreground">—</span>}
              </TableCell>
              <TableCell className="hidden pr-3 text-right text-muted-foreground sm:table-cell">
                <RelativeTime iso={m.receivedAt} />
              </TableCell>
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
        />
      )}
    </div>
  )
}
