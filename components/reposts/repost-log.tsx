'use client'

import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, Toolbar } from '@/components/shared/table-controls'
import { useRepostPosts } from '@/lib/api/hooks'
import type { RepostSource, RepostStatus } from '@/lib/api/repost'
import { formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { channelUrl, REPOST_STATUS } from './labels'

function Upcoming({ iso }: { iso: string }) {
  const ms = new Date(iso).getTime() - Date.now()
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {ms <= 60_000 ? 'сейчас' : `через ${formatDuration(ms / 1000)}`}
    </time>
  )
}

export function RepostLog({ sources }: { sources: RepostSource[] }) {
  const [sourceId, setSourceId] = useState<string | undefined>()
  const [status, setStatus] = useState<RepostStatus | undefined>()
  const { data, error, isLoading, mutate } = useRepostPosts({ sourceId, status })

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <section className="glass overflow-hidden rounded-2xl border" aria-label="Журнал репостов">
      <Toolbar>
        <span className="text-sm font-medium">Журнал репостов</span>
        {sources.length > 1 && (
          <FilterSelect label="Источник" value={sourceId} onChange={setSourceId} options={sources.map((s) => ({ value: s.id, label: `@${s.username}` }))} allLabel="Все источники" />
        )}
        <FilterSelect
          label="Статус"
          value={status}
          onChange={(v) => setStatus(v as RepostStatus | undefined)}
          options={(Object.keys(REPOST_STATUS) as RepostStatus[]).map((k) => ({ value: k, label: REPOST_STATUS[k].label }))}
          allLabel="Любой статус"
        />
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="min-w-64">Пост</TableHead>
            <TableHead>Куда</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead>Когда</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={4} rows={6} />
          ) : !data?.length ? (
            <TableEmptyRow cols={4}>Репостов пока нет — они появятся после первого нового поста в источнике</TableEmptyRow>
          ) : (
            data.map((p) => (
              <TableRow key={p.id} className="align-top">
                <TableCell className="max-w-md whitespace-normal">
                  <a
                    href={`${channelUrl(p.sourceUsername)}/${p.postIds[0]}`}
                    target="_blank"
                    rel="noreferrer"
                    className="line-clamp-2 text-sm hover:underline underline-offset-2"
                  >
                    {p.preview ?? `Пост №${p.postIds[0]}`}
                  </a>
                  {p.error && <p className="mt-1 text-xs text-muted-foreground text-pretty">{p.error}</p>}
                </TableCell>
                <TableCell className="text-sm">
                  <div className="flex min-w-0 flex-col">
                    <span className="max-w-44 truncate">{p.accountName}</span>
                    {p.channelUsername && <span className="max-w-44 truncate text-xs text-muted-foreground">@{p.channelUsername}</span>}
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className={cn('border-transparent', REPOST_STATUS[p.status].className)}>
                    {REPOST_STATUS[p.status].label}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {p.status === 'scheduled' ? <Upcoming iso={p.scheduledAt} /> : <RelativeTime iso={p.doneAt ?? p.scheduledAt} />}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </section>
  )
}
