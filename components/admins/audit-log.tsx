'use client'

import { Fragment, useState } from 'react'
import { ChevronDownIcon, ChevronRightIcon, ScrollTextIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { JsonView, Mono } from '@/components/shared/primitives'
import { FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { useAdmins, useAuditLog } from '@/lib/api/hooks'
import type { AuditEntry, AuditQuery } from '@/lib/api/admins'
import { actionLabel } from '@/lib/audit-labels'
import { formatNumber } from '@/lib/format'
import { useAccess } from '@/lib/use-access'

const KINDS = [
  { value: 'changes', label: 'Изменения' },
  { value: 'access', label: 'Входы и выходы' },
  { value: 'problems', label: 'Ошибки и отказы' },
]

function ResultBadge({ e }: { e: AuditEntry }) {
  if (e.kind === 'denied') return <Badge variant="destructive">Отказ</Badge>
  if (!e.ok) return <Badge variant="destructive">Ошибка</Badge>
  if (e.kind === 'access') return <Badge variant="outline">Доступ</Badge>
  return <Badge variant="secondary">Выполнено</Badge>
}

const dateTime = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function AuditLog() {
  const { can } = useAccess()
  const { data: admins } = useAdmins(can('admins', 'view'))
  const [adminId, setAdminId] = useState<string | undefined>()
  const [kind, setKind] = useState<AuditQuery['kind']>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [open, setOpen] = useState<string | null>(null)
  const query: AuditQuery = { adminId, kind, search, page, pageSize }
  const { data, error, isLoading, mutate } = useAuditLog(query)

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />

  const adminOptions = (admins ?? []).map((a) => ({ value: a.id, label: a.name }))
  const filtered = !!adminId || kind !== 'all' || !!search

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Toolbar>
        <SearchInput
          value={search}
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
          placeholder="Действие, логин или описание"
          className="w-64"
        />
        <FilterSelect
          label="Администратор"
          value={adminId}
          onChange={(v) => {
            setAdminId(v)
            setPage(1)
          }}
          options={adminOptions}
          allLabel="Все администраторы"
        />
        <FilterSelect
          label="Тип записи"
          value={kind === 'all' ? undefined : kind}
          onChange={(v) => {
            setKind((v as AuditQuery['kind']) ?? 'all')
            setPage(1)
          }}
          options={KINDS}
          allLabel="Все записи"
        />
        <span className="ml-auto text-xs text-muted-foreground tabular">{data ? `${formatNumber(data.total)} записей` : ''}</span>
      </Toolbar>
      {data && data.total === 0 && !filtered ? (
        <div className="p-4">
          <EmptyState icon={ScrollTextIcon} title="Журнал пока пуст" description="Здесь появятся входы в панель и все изменения, которые делают администраторы." />
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8">
                  <span className="sr-only">Подробности</span>
                </TableHead>
                <TableHead>Время</TableHead>
                <TableHead>Кто</TableHead>
                <TableHead>Действие</TableHead>
                <TableHead>Результат</TableHead>
                <TableHead>IP</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data ? (
                <TableSkeletonRows cols={6} rows={8} />
              ) : !data?.items.length ? (
                <TableEmptyRow cols={6}>
                  <p className="px-4 py-8 text-center text-sm text-muted-foreground">Ничего не найдено</p>
                </TableEmptyRow>
              ) : (
                data.items.map((e) => {
                  const expanded = open === e.id
                  const hasDetails = e.details != null || !!e.error
                  return (
                    <Fragment key={e.id}>
                      <TableRow className={hasDetails ? 'cursor-pointer' : undefined} onClick={() => hasDetails && setOpen(expanded ? null : e.id)}>
                        <TableCell className="pr-0 text-muted-foreground">
                          {hasDetails && (expanded ? <ChevronDownIcon className="size-4" /> : <ChevronRightIcon className="size-4" />)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular">{dateTime.format(new Date(e.at))}</TableCell>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="text-sm">{e.adminName}</span>
                            <Mono className="text-xs text-muted-foreground">{e.adminLogin}</Mono>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex min-w-0 flex-col">
                            <span className="text-sm">{actionLabel(e.action)}</span>
                            {e.summary && <span className="max-w-96 truncate text-xs text-muted-foreground">{e.summary}</span>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <ResultBadge e={e} />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <Mono>{e.ip ?? '—'}</Mono>
                        </TableCell>
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell />
                          <TableCell colSpan={5} className="py-3">
                            <div className="flex flex-col gap-2">
                              {e.error && <p className="text-sm text-destructive">{e.error}</p>}
                              {e.details != null && <JsonView value={e.details} />}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })
              )}
            </TableBody>
          </Table>
          {data && data.total > 0 && (
            <TablePagination
              page={page}
              pageSize={pageSize}
              total={data.total}
              onPageChange={setPage}
              onPageSizeChange={(s) => {
                setPageSize(s)
                setPage(1)
              }}
              pageSizes={[50, 100, 200]}
            />
          )}
        </>
      )}
    </div>
  )
}
