'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { UserRoundCogIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterSelect, SearchInput, Toolbar } from '@/components/shared/table-controls'
import { useAccounts } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { accountStatusMeta } from '@/lib/labels'
import { ACCOUNT_ROLES, readsChats, type AccountRole, type AccountStatus } from '@/lib/types'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useSyncUrl } from '@/lib/url-state'
import { AccountActionsMenu } from './account-actions'
import { AccountName } from './account-name'
import { AccountRoleSelect, ROLE_META } from './account-role-select'
import { AddAccountDialog } from './add-account-dialog'
import { BulkRolesDialog } from './bulk-roles-dialog'
import { ChatLossCard } from './chat-loss-card'
import { humanizeError } from "@/lib/error-explain"

const PROBLEM: AccountStatus[] = ['error', 'auth_required']
const STATUS_OPTIONS = [
  { value: 'problems', label: 'Требуют внимания' },
  ...(Object.keys(accountStatusMeta) as AccountStatus[]).map((s) => ({ value: s, label: accountStatusMeta[s].label })),
]

export function AccountsView({ initialStatus }: { initialStatus?: string }) {
  const router = useRouter()
  const { data, error, isLoading, mutate } = useAccounts()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<string | undefined>(initialStatus)
  const [category, setCategory] = useState<string | undefined>()
  const [role, setRole] = useState<string | undefined>()
  useSyncUrl({ status, role })

  const categoryOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const a of data ?? []) if (a.workCategoryId && a.workCategoryName) seen.set(a.workCategoryId, a.workCategoryName)
    const options = [...seen].map(([value, label]) => ({ value, label })).sort((x, y) => x.label.localeCompare(y.label, 'ru'))
    return data?.some((a) => !a.workCategoryId) && options.length ? [...options, { value: 'none', label: 'Без категории' }] : options
  }, [data])

  const roleCounts = useMemo(() => {
    const counts: Partial<Record<AccountRole, number>> = {}
    for (const a of data ?? []) counts[a.role] = (counts[a.role] ?? 0) + 1
    return counts
  }, [data])

  const items = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (data ?? []).filter(
      (a) =>
        (!status || (status === 'problems' ? PROBLEM.includes(a.status) : a.status === status)) &&
        (!category || (category === 'none' ? !a.workCategoryId : a.workCategoryId === category)) &&
        (!role || a.role === role) &&
        (!s ||
          a.displayName.toLowerCase().includes(s) ||
          [...a.roles.senderIn, ...a.roles.spammerIn, ...a.roles.inviterIn].some((r) => r.name.toLowerCase().includes(s)) ||
          (a.workCategoryName ?? '').toLowerCase().includes(s) ||
          (a.username ?? '').includes(s.replace('@', '')) ||
          a.telegramId.includes(s)),
    )
  }, [data, search, status, category, role])

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const visibleSelected = items.filter((a) => selected.has(a.id))
  const allVisible = items.length > 0 && visibleSelected.length === items.length
  const toggleOne = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const toggleAll = (on: boolean) => setSelected(on ? new Set(items.map((a) => a.id)) : new Set())

  const cols = 10
  const filtered = Boolean(search || status || category || role)
  const resetFilters = () => {
    setSearch('')
    setStatus(undefined)
    setCategory(undefined)
    setRole(undefined)
  }

  return (
    <>
      <PageHeader
        title="Универсальные аккаунты"
        description="Telegram-аккаунты, через которые система читает чаты, пишет авторам заявок, комментирует каналы и разыгрывает провокации. Роль аккаунта выбирается прямо в таблице."
        actions={<AddAccountDialog />}
      />
      <PageBody>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}
        <ChatLossCard />
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="overflow-x-auto border-b px-3 py-2">
            <ToggleGroup
              size="sm"
              variant="outline"
              spacing={0}
              value={[role ?? 'all']}
              onValueChange={(v) => v[0] && setRole(v[0] === 'all' ? undefined : v[0])}
              aria-label="Роль аккаунта"
            >
              <ToggleGroupItem value="all" className="gap-1.5 px-2.5 text-xs">
                Все
                <span className="tabular text-muted-foreground">{data?.length ?? 0}</span>
              </ToggleGroupItem>
              {ACCOUNT_ROLES.map((r) => (
                <ToggleGroupItem key={r} value={r} className="gap-1.5 px-2.5 text-xs">
                  {ROLE_META[r].label}
                  <span className="tabular text-muted-foreground">{roleCounts[r] ?? 0}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <Toolbar>
            <SearchInput value={search} onChange={setSearch} placeholder="Название, категория, @username или ID" />
            <FilterSelect label="Статус" allLabel="Все статусы" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
            {categoryOptions.length > 0 && (
              <FilterSelect label="Категория работы" allLabel="Все категории" value={category} onChange={setCategory} options={categoryOptions} />
            )}
            {filtered && (
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                Сбросить
              </Button>
            )}
          </Toolbar>
          {visibleSelected.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 border-b bg-muted/50 px-3 py-2 text-sm">
              <span className="font-medium tabular">Выбрано: {visibleSelected.length}</span>
              <BulkRolesDialog accountIds={visibleSelected.map((a) => a.id)} onDone={() => setSelected(new Set())} />
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
                Снять выбор
              </Button>
            </div>
          )}
          <Table className="text-[13px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-8 pl-3">
                  <Checkbox
                    aria-label="Выбрать все показанные аккаунты"
                    checked={allVisible}
                    indeterminate={visibleSelected.length > 0 && !allVisible}
                    onCheckedChange={(v) => toggleAll(v === true)}
                  />
                </TableHead>
                <TableHead>Аккаунт</TableHead>
                <TableHead className="hidden lg:table-cell">ID</TableHead>
                <TableHead className="hidden sm:table-cell">Статус</TableHead>
                <TableHead className="hidden md:table-cell">Роль</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Чаты</TableHead>
                <TableHead className="hidden text-right md:table-cell">Обработано</TableHead>
                <TableHead className="hidden md:table-cell">Активность</TableHead>
                <TableHead className="hidden xl:table-cell">Последняя ошибка</TableHead>
                <TableHead className="w-10 pr-3"><span className="sr-only">Действия</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data && <TableSkeletonRows cols={cols} rows={6} />}
              {data && items.length === 0 && (
                <TableEmptyRow cols={cols}>
                  <EmptyState
                    icon={UserRoundCogIcon}
                    title={filtered ? 'Аккаунты не найдены' : 'Нет подключённых аккаунтов'}
                    description={filtered ? 'Измените условия поиска или сбросьте фильтр.' : 'Подключите первый Telegram-аккаунт, чтобы начать мониторинг чатов.'}
                    action={filtered ? <Button size="sm" variant="outline" onClick={resetFilters}>Сбросить фильтры</Button> : <AddAccountDialog />}
                  />
                </TableEmptyRow>
              )}
              {items.map((a) => (
                <TableRow
                  key={a.id}
                  className="cursor-pointer"
                  data-state={selected.has(a.id) ? 'selected' : undefined}
                  onClick={() => router.push(`/accounts/${a.id}`)}
                >
                  <TableCell className="pl-3 align-top" onClick={(e) => e.stopPropagation()}>
                    <Checkbox aria-label={`Выбрать ${a.displayName}`} checked={selected.has(a.id)} onCheckedChange={(v) => toggleOne(a.id, v === true)} />
                  </TableCell>
                  <TableCell className="max-sm:w-full max-sm:max-w-0">
                    <Link href={`/accounts/${a.id}`} className="flex flex-col outline-none focus-visible:underline" onClick={(e) => e.stopPropagation()}>
                      <AccountName name={a.displayName} category={a.workCategoryName} className="font-medium" />
                      <span className="truncate text-xs text-muted-foreground">{a.username ? `@${a.username}` : 'username не задан'} · {a.phone}</span>
                    </Link>
                    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                      <StatusBadge meta={accountStatusMeta[a.status]} />
                      <span className="tabular">{a.activeChatsCount} / {a.chatsCount} чатов{readsChats(a.role) ? '' : ' · не парсит'}</span>
                      {a.problemChatsCount > 0 && <span className="text-destructive">{a.problemChatsCount} с ошибкой</span>}
                    </span>
                    <AccountRoleSelect accountId={a.id} accountName={a.displayName} role={a.role} className="mt-1.5 md:hidden" />
                  </TableCell>
                  <TableCell className="hidden lg:table-cell"><Mono>{a.telegramId}</Mono></TableCell>
                  <TableCell className="hidden sm:table-cell"><StatusBadge meta={accountStatusMeta[a.status]} /></TableCell>
                  <TableCell className="hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
                    <AccountRoleSelect accountId={a.id} accountName={a.displayName} role={a.role} />
                  </TableCell>
                  <TableCell className="hidden text-right tabular sm:table-cell" onClick={(e) => e.stopPropagation()}>
                    <Link href={`/accounts/${a.id}?tab=chats`} className="inline-flex flex-col items-end hover:underline">
                      <span>{a.activeChatsCount} / {a.chatsCount}</span>
                      {!readsChats(a.role) && <span className="text-xs text-muted-foreground">не парсит</span>}
                      {a.problemChatsCount > 0 && <span className="text-xs text-destructive">{a.problemChatsCount} с ошибкой</span>}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-right tabular md:table-cell">{formatNumber(a.messagesProcessed)}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell"><RelativeTime iso={a.lastActivityAt} /></TableCell>
                  <TableCell className="hidden max-w-72 xl:table-cell">
                    {a.lastError ? <span className="line-clamp-2 text-destructive">{humanizeError(a.lastError)}</span> : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="pr-3" onClick={(e) => e.stopPropagation()}>
                    <AccountActionsMenu account={a} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {data && (
            <div className="border-t px-3 py-2 text-xs text-muted-foreground">
              Чаты: в мониторинге / всего. Показано {items.length} из {data.length}.
            </div>
          )}
        </div>
      </PageBody>
    </>
  )
}
