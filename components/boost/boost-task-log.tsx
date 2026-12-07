'use client'

import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { useBoostTasks } from '@/lib/api/hooks'
import type { BoostAction, BoostCampaign, BoostTaskStatus } from '@/lib/api/boost'
import { formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ACTION_META, ACTIONS, TASK_STATUS } from './labels'

const PAGE_SIZE = 25

function Upcoming({ iso }: { iso: string }) {
  const ms = new Date(iso).getTime() - Date.now()
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {ms <= 60_000 ? 'сейчас' : `через ${formatDuration(ms / 1000)}`}
    </time>
  )
}

export function BoostTaskLog({ campaigns }: { campaigns: BoostCampaign[] }) {
  const [campaignId, setCampaignId] = useState<string | undefined>()
  const [action, setAction] = useState<BoostAction | undefined>()
  const [status, setStatus] = useState<BoostTaskStatus | undefined>()
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useBoostTasks({ campaignId, action, status, page, pageSize: PAGE_SIZE })

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <section className="glass overflow-hidden rounded-2xl border" aria-label="Журнал действий">
      <Toolbar>
        <span className="text-sm font-medium">Журнал действий</span>
        <FilterSelect label="Канал" value={campaignId} onChange={(v) => (setCampaignId(v), setPage(1))} options={campaigns.map((c) => ({ value: c.id, label: c.channelTitle || c.name }))} allLabel="Все каналы" />
        <FilterSelect
          label="Действие"
          value={action}
          onChange={(v) => (setAction(v as BoostAction | undefined), setPage(1))}
          options={ACTIONS.map((a) => ({ value: a, label: ACTION_META[a].label }))}
          allLabel="Все действия"
        />
        <FilterSelect
          label="Статус"
          value={status}
          onChange={(v) => (setStatus(v as BoostTaskStatus | undefined), setPage(1))}
          options={(Object.keys(TASK_STATUS) as BoostTaskStatus[]).map((k) => ({ value: k, label: TASK_STATUS[k].label }))}
          allLabel="Любой статус"
        />
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Действие</TableHead>
            <TableHead>Аккаунт</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead className="min-w-64">Результат</TableHead>
            <TableHead>Когда</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={5} rows={6} />
          ) : !data?.items.length ? (
            <TableEmptyRow cols={5}>Действий пока нет — добавьте канал и подпишите на него аккаунты</TableEmptyRow>
          ) : (
            data.items.map((t) => {
              const meta = ACTION_META[t.action]
              const Icon = meta.icon
              return (
                <TableRow key={t.id} className="align-top">
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md', meta.tone)}>
                        <Icon className="size-3.5" aria-hidden />
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <span className="text-sm">{meta.short}</span>
                        <span className="max-w-40 truncate text-xs text-muted-foreground">{t.campaignName}</span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-sm">{t.accountName}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={cn('border-transparent', TASK_STATUS[t.status].className)}>
                      {TASK_STATUS[t.status].label}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-md whitespace-normal text-xs">
                    {t.detail && <p className={cn(t.action === 'comment' && 'text-foreground')}>{t.action === 'comment' ? `«${t.detail}»` : t.detail}</p>}
                    {t.error && <p className="text-muted-foreground text-pretty">{t.error}</p>}
                    {!t.detail && !t.error && <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {t.status === 'scheduled' ? <Upcoming iso={t.scheduledAt} /> : <RelativeTime iso={t.doneAt ?? t.scheduledAt} />}
                  </TableCell>
                </TableRow>
              )
            })
          )}
        </TableBody>
      </Table>
      {data && data.total > 0 && <TablePagination page={page} pageSize={PAGE_SIZE} total={data.total} onPageChange={setPage} />}
    </section>
  )
}
