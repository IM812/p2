'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowDownIcon, ArrowUpIcon, MessagesSquareIcon, PauseIcon, PlayIcon, Trash2Icon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { api, errorMessage, revalidate, useChats } from '@/lib/api/hooks'
import { useAccountOptions, useCategoryOptions } from '@/lib/api/options'
import type { ChatQuery } from '@/lib/api/service'
import { formatNumber, pluralize } from '@/lib/format'
import { chatStatusMeta, chatTypeLabel } from '@/lib/labels'
import type { ChatStatus, ID } from '@/lib/types'
import { useSyncUrl } from '@/lib/url-state'
import { cn } from '@/lib/utils'
import { runBulk } from './actions'
import { ChatSheet } from './chat-sheet'

const STATUS_OPTIONS = (Object.keys(chatStatusMeta) as ChatStatus[]).map((s) => ({ value: s, label: chatStatusMeta[s].label }))

function SortHead({
  label,
  field,
  query,
  onSort,
  className,
}: {
  label: string
  field: NonNullable<ChatQuery['sort']>
  query: ChatQuery
  onSort: (f: NonNullable<ChatQuery['sort']>) => void
  className?: string
}) {
  const active = (query.sort ?? 'activity') === field
  const Icon = query.dir === 'asc' ? ArrowUpIcon : ArrowDownIcon
  return (
    <TableHead className={className} aria-sort={active ? (query.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(field)} className={cn('inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', active ? 'text-foreground' : 'text-muted-foreground')}>
        {label}
        {active && <Icon aria-hidden className="size-3" />}
      </button>
    </TableHead>
  )
}

export function ChatsTable({
  fixed,
  initial,
  syncUrl = false,
  initialOpenChat,
}: {
  fixed?: { accountId?: ID; categoryId?: ID }
  initial?: ChatQuery
  syncUrl?: boolean
  initialOpenChat?: ID
}) {
  const [query, setQuery] = useState<ChatQuery>({ sort: 'activity', dir: 'desc', page: 1, pageSize: 25, ...initial })
  const [selected, setSelected] = useState<Set<ID>>(new Set())
  const [openChat, setOpenChat] = useState<ID | null>(initialOpenChat ?? null)
  const [bulkCategory, setBulkCategory] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const effective = { ...query, ...fixed }
  const { data, error, isLoading, mutate } = useChats(effective)
  const accountOptions = useAccountOptions()
  const categoryOptions = useCategoryOptions()

  useSyncUrl(
    { q: query.search, account: query.accountId, category: query.categoryId, status: query.status, sort: query.sort === 'activity' ? undefined : query.sort, dir: query.dir === 'desc' ? undefined : query.dir, page: query.page === 1 ? undefined : query.page },
    syncUrl,
  )

  const update = (patch: Partial<ChatQuery>) => {
    setQuery((q) => ({ ...q, page: 1, ...patch }))
    setSelected(new Set())
  }

  const pageIds = useMemo(() => data?.items.map((c) => c.id) ?? [], [data])
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id))
  const someOnPage = pageIds.some((id) => selected.has(id))

  async function bulk(kind: string, patch: Parameters<typeof api.bulkUpdateChats>[1]) {
    setPending(kind)
    try {
      await runBulk([...selected], patch)
      setSelected(new Set())
      setBulkCategory(null)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  const cols = fixed?.accountId ? 8 : 9
  const hasFilters = Boolean(query.search || query.status || (!fixed?.accountId && query.accountId) || (!fixed?.categoryId && query.categoryId))

  return (
    <div className="flex min-w-0 flex-col">
      <Toolbar>
        <SearchInput value={query.search ?? ''} onChange={(v) => update({ search: v || undefined })} placeholder="Название, @username или ID" />
        {!fixed?.accountId && (
          <FilterSelect label="Аккаунт" allLabel="Все аккаунты" value={query.accountId} onChange={(v) => update({ accountId: v })} options={accountOptions} />
        )}
        {!fixed?.categoryId && (
          <FilterSelect
            label="Категория"
            allLabel="Все категории"
            value={query.categoryId}
            onChange={(v) => update({ categoryId: v as ChatQuery['categoryId'] })}
            options={[{ value: 'none', label: 'Без категории' }, ...categoryOptions]}
          />
        )}
        <FilterSelect label="Статус" allLabel="Все статусы" value={query.status} onChange={(v) => update({ status: v as ChatStatus | undefined })} options={STATUS_OPTIONS} />
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={() => update({ search: undefined, status: undefined, accountId: fixed?.accountId ? query.accountId : undefined, categoryId: fixed?.categoryId ? query.categoryId : undefined })}>
            Сбросить
          </Button>
        )}
      </Toolbar>

      {selected.size > 0 && (
        <div role="region" aria-label="Массовые действия" className="flex flex-wrap items-center gap-2 border-b bg-accent/60 px-3 py-2 text-[13px]">
          <span className="font-medium tabular">Выбрано: {selected.size}</span>
          <span aria-hidden className="h-4 w-px bg-border" />
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => bulk('on', { status: 'active' })}>
            {pending === 'on' ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
            Включить мониторинг
          </Button>
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => bulk('off', { status: 'stopped' })}>
            {pending === 'off' ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
            Остановить
          </Button>
          <span aria-hidden className="h-4 w-px bg-border" />
          <Select
            items={categoryOptions}
            value={bulkCategory}
            onValueChange={(v) => setBulkCategory(v as string | null)}
          >
            <SelectTrigger size="sm" aria-label="Категория для выбранных чатов" className="min-w-44 bg-card">
              <SelectValue placeholder="Назначить категорию…" />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {categoryOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button size="sm" disabled={!bulkCategory || !!pending} onClick={() => bulk('cat', { categoryId: bulkCategory })}>
            {pending === 'cat' && <Spinner data-icon="inline-start" />}
            Применить
          </Button>
          <span aria-hidden className="h-4 w-px bg-border" />
          <Button size="sm" variant="outline" className="text-destructive" disabled={!!pending} onClick={() => setConfirmDelete(true)}>
            <Trash2Icon data-icon="inline-start" />
            Удалить
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
            <XIcon data-icon="inline-start" />
            Снять выделение
          </Button>
        </div>
      )}

      {error && (
        <div className="p-3">
          <ErrorState error={error} onRetry={() => mutate()} />
        </div>
      )}

      <Table className="text-[13px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-9 pl-3">
              <Checkbox
                aria-label="Выбрать все чаты на странице"
                checked={allOnPage}
                indeterminate={someOnPage && !allOnPage}
                onCheckedChange={(c) =>
                  setSelected((s) => {
                    const n = new Set(s)
                    pageIds.forEach((id) => (c ? n.add(id) : n.delete(id)))
                    return n
                  })
                }
              />
            </TableHead>
            <SortHead label="Чат" field="title" query={query} onSort={(f) => update({ sort: f, dir: query.sort === f && query.dir === 'asc' ? 'desc' : 'asc' })} />
            <TableHead className="hidden xl:table-cell">Telegram ID</TableHead>
            {!fixed?.accountId && <TableHead className="hidden lg:table-cell">Аккаунт</TableHead>}
            <TableHead className="hidden sm:table-cell">Категория</TableHead>
            <TableHead className="hidden sm:table-cell">Статус</TableHead>
            <SortHead label="Сообщений" field="messages" className="hidden text-right md:table-cell" query={query} onSort={(f) => update({ sort: f, dir: query.sort === f && query.dir === 'desc' ? 'asc' : 'desc' })} />
            <TableHead className="hidden 2xl:table-cell">Последнее сообщение</TableHead>
            <SortHead label="Активность" field="activity" className="hidden pr-3 sm:table-cell" query={query} onSort={(f) => update({ sort: f, dir: query.sort === f && query.dir === 'desc' ? 'asc' : 'desc' })} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data && <TableSkeletonRows cols={cols} rows={10} />}
          {data && data.items.length === 0 && (
            <TableEmptyRow cols={cols}>
              <EmptyState
                icon={MessagesSquareIcon}
                title={hasFilters ? 'Чаты не найдены' : 'Чатов пока нет'}
                description={
                  hasFilters
                    ? 'Измените условия поиска или сбросьте фильтры.'
                    : 'Чаты появятся после того, как подключённый аккаунт вступит в группы и синхронизирует список диалогов.'
                }
                action={hasFilters ? <Button size="sm" variant="outline" onClick={() => update({ search: undefined, status: undefined, accountId: undefined, categoryId: undefined })}>Сбросить фильтры</Button> : undefined}
              />
            </TableEmptyRow>
          )}
          {data?.items.map((c) => (
            <TableRow key={c.id} data-state={selected.has(c.id) ? 'selected' : undefined} className="cursor-pointer" onClick={() => setOpenChat(c.id)}>
              <TableCell className="pl-3" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  aria-label={`Выбрать «${c.title}»`}
                  checked={selected.has(c.id)}
                  onCheckedChange={(v) =>
                    setSelected((s) => {
                      const n = new Set(s)
                      if (v) n.add(c.id)
                      else n.delete(c.id)
                      return n
                    })
                  }
                />
              </TableCell>
              <TableCell className="max-w-64 max-sm:w-full max-sm:max-w-0 max-sm:pr-3">
                <button type="button" className="flex max-w-full flex-col text-left outline-none focus-visible:underline" onClick={(e) => { e.stopPropagation(); setOpenChat(c.id) }}>
                  <span className="max-w-full truncate font-medium">{c.title}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground">
                    {chatTypeLabel[c.type]}
                    {c.username ? ` · @${c.username}` : ''}
                  </span>
                </button>
                <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                  <StatusBadge meta={chatStatusMeta[c.status]} />
                  <span className="max-w-40 truncate">{c.categoryName ?? 'Без категории'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular">{formatNumber(c.messagesProcessed)} сообщ.</span>
                </span>
              </TableCell>
              <TableCell className="hidden xl:table-cell">
                <Mono>{c.telegramId}</Mono>
              </TableCell>
              {!fixed?.accountId && (
                <TableCell className="hidden max-w-40 truncate lg:table-cell" onClick={(e) => e.stopPropagation()}>
                  <Link href={`/accounts/${c.accountId}`} className="hover:underline">
                    {c.accountName}
                  </Link>
                </TableCell>
              )}
              <TableCell className="hidden max-w-40 truncate sm:table-cell">
                {c.categoryName ?? <span className="text-muted-foreground">Не назначена</span>}
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <StatusBadge meta={chatStatusMeta[c.status]} />
              </TableCell>
              <TableCell className="hidden text-right tabular md:table-cell">{formatNumber(c.messagesProcessed)}</TableCell>
              <TableCell className="hidden max-w-72 2xl:table-cell">
                <span className="line-clamp-1 text-muted-foreground">{c.lastMessagePreview ?? '—'}</span>
              </TableCell>
              <TableCell className="hidden pr-3 text-muted-foreground sm:table-cell">
                <RelativeTime iso={c.lastActivityAt} />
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
          onPageChange={(page) => setQuery((q) => ({ ...q, page }))}
          onPageSizeChange={(pageSize) => update({ pageSize })}
        />
      )}

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        destructive
        title={`Удалить ${pluralize(selected.size, ['чат', 'чата', 'чатов'])} из панели?`}
        description="Чаты и их сообщения будут удалены из панели. Из Telegram аккаунт не выходит: если он всё ещё состоит в чате, тот вернётся после обновления списка."
        confirmLabel="Удалить"
        onConfirm={async () => {
          const res = await api.deleteChats([...selected])
          setSelected(new Set())
          await revalidate('chats', 'chat', 'accounts', 'account', 'categories', 'category', 'overview', 'events')
          toast.success(`Удалено: ${pluralize(res.deleted, ['чат', 'чата', 'чатов'])}`)
        }}
      />

      <ChatSheet chatId={openChat} onOpenChange={(o) => !o && setOpenChat(null)} />
    </div>
  )
}
