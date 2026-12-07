'use client'

import { useCallback, useMemo } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { InboxIcon } from 'lucide-react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { revalidate, useNeurocomment, useNeurocomments } from '@/lib/api/hooks'
import { useCampaign } from './campaign-context'
import { formatNumber } from '@/lib/format'
import { neurocommentStatusMeta, rejectReasonLabel } from '@/lib/labels'
import { NEUROCOMMENT_STATUSES, type NeurocommentItem, type NeurocommentQuery, type NeurocommentStatus } from '@/lib/neurocomment'
import { cn } from '@/lib/utils'
import { presetRange, Score } from './nc-shared'
import { humanizeError } from "@/lib/error-explain"

const PERIODS = [
  { value: '1', label: 'Сегодня' },
  { value: '7', label: '7 дней' },
  { value: '30', label: '30 дней' },
]
const RELEVANCE = [
  { value: '40', label: 'Релевантность от 40' },
  { value: '60', label: 'Релевантность от 60' },
  { value: '80', label: 'Релевантность от 80' },
]

export function NeurocommentQueue() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const { id: campaignId } = useCampaign()
  const { data: view } = useNeurocomment(campaignId)

  const status = (params.get('status') ?? undefined) as NeurocommentQuery['status']
  const channelId = params.get('channel') ?? undefined
  const period = params.get('period') ?? undefined
  const minRelevance = params.get('rel') ?? undefined
  const search = params.get('q') ?? ''
  const page = Number(params.get('page') ?? 1)
  const pageSize = Number(params.get('size') ?? 25)

  const setParam = useCallback(
    (patch: Record<string, string | undefined>) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v)
        else next.delete(k)
      }
      if (!('page' in patch)) next.delete('page')
      router.replace(`${pathname}?${next.toString()}`, { scroll: false })
    },
    [params, pathname, router],
  )

  const query = useMemo<NeurocommentQuery>(() => {
    const q: NeurocommentQuery = { campaignId, page, pageSize }
    if (status) q.status = status
    if (channelId) q.channelId = channelId
    if (period) Object.assign(q, presetRange(Number(period)))
    if (minRelevance) q.minRelevance = Number(minRelevance)
    if (search) q.search = search
    return q
  }, [campaignId, status, channelId, period, minRelevance, search, page, pageSize])

  const { data, error } = useNeurocomments(query)
  const counts = data?.counts ?? {}
  const activeCount = (['found', 'analyzing', 'relevant', 'awaiting_generation', 'generating', 'generated', 'approved', 'sending'] as NeurocommentStatus[]).reduce(
    (n, s) => n + (counts[s] ?? 0),
    0,
  )
  const awaiting = counts.awaiting_approval ?? 0

  const statusOptions = [
    { value: 'active', label: `В работе · ${formatNumber(activeCount)}` },
    ...NEUROCOMMENT_STATUSES.map((s) => ({ value: s, label: `${neurocommentStatusMeta[s].label} · ${formatNumber(counts[s] ?? 0)}` })),
  ]

  return (
    <PageBody>
      <Section
        title="Очередь комментариев"
        description="Каждая найденная публикация и путь её обработки. Обновляется автоматически"
        actions={
          awaiting > 0 && status !== 'awaiting_approval' ? (
            <button
              type="button"
              onClick={() => setParam({ status: 'awaiting_approval' })}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-warning/30 bg-warning-soft px-2.5 text-xs font-medium text-warning hover:bg-warning-soft/70"
            >
              Ждут подтверждения: <span className="tabular-nums">{awaiting}</span>
            </button>
          ) : null
        }
      >
        <Toolbar>
          <FilterSelect label="Статус" value={status} onChange={(v) => setParam({ status: v })} options={statusOptions} allLabel="Все статусы" />
          <FilterSelect
            label="Источник"
            value={channelId}
            onChange={(v) => setParam({ channel: v })}
            options={(view?.channels ?? []).map((c) => ({ value: c.id, label: c.title || c.link }))}
            allLabel="Все источники"
          />
          <FilterSelect label="Период" value={period} onChange={(v) => setParam({ period: v })} options={PERIODS} allLabel="Весь период" />
          <FilterSelect label="Релевантность" value={minRelevance} onChange={(v) => setParam({ rel: v })} options={RELEVANCE} allLabel="Любая релевантность" />
          <SearchInput value={search} onChange={(v) => setParam({ q: v || undefined })} placeholder="Поиск по тексту поста или комментария" className="sm:ml-auto" />
        </Toolbar>

        {error && !data ? (
          <ErrorState error={error} onRetry={() => revalidate('neurocomments')} />
        ) : (
          <>
            <Table className="min-w-[56rem] table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">Источник</TableHead>
                  <TableHead>Публикация</TableHead>
                  <TableHead className="w-28">Релевантность</TableHead>
                  <TableHead>Комментарий</TableHead>
                  <TableHead className="w-28">Найдено</TableHead>
                  <TableHead className="w-48">Статус</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!data ? (
                  <TableSkeletonRows cols={6} rows={6} />
                ) : data.items.length === 0 ? (
                  <TableEmptyRow cols={6}>
                    <EmptyState
                      icon={InboxIcon}
                      title={Object.keys(counts).length ? 'Ничего не найдено' : 'Очередь пуста'}
                      description={
                        Object.keys(counts).length
                          ? 'Измените фильтры, чтобы увидеть другие публикации.'
                          : view?.channels.length
                            ? 'Новые посты подключённых каналов появятся здесь сразу после обнаружения. Старые посты не обрабатываются.'
                            : 'Добавьте каналы в разделе «Источники», чтобы начать.'
                      }
                    />
                  </TableEmptyRow>
                ) : (
                  data.items.map((item) => <QueueRow key={item.id} item={item} minRelevance={view?.settings.minRelevance} />)
                )}
              </TableBody>
            </Table>
            {data && data.total > 0 && (
              <TablePagination
                page={page}
                pageSize={pageSize}
                total={data.total}
                onPageChange={(p) => setParam({ page: String(p) })}
                onPageSizeChange={(s) => setParam({ size: String(s) })}
              />
            )}
          </>
        )}
      </Section>
    </PageBody>
  )
}

function QueueRow({ item, minRelevance }: { item: NeurocommentItem; minRelevance?: number }) {
  const { base } = useCampaign()
  const href = `${base}/queue/${item.id}`
  return (
    <TableRow className="relative cursor-pointer align-top">
      <TableCell className="truncate font-medium">
        <Link href={href} className="after:absolute after:inset-0 focus-visible:outline-none" aria-label={`Открыть публикацию из «${item.channelTitle}»`}>
          {item.channelTitle}
        </Link>
      </TableCell>
      <TableCell>
        <p className="line-clamp-2 whitespace-normal text-sm text-pretty text-muted-foreground">{item.postText}</p>
      </TableCell>
      <TableCell>
        <Score value={item.relevanceScore} threshold={minRelevance} label="Релевантность" />
      </TableCell>
      <TableCell>
        {item.commentText ? (
          <p className="line-clamp-2 whitespace-normal text-sm text-pretty">{item.commentText}</p>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        <RelativeTime iso={item.createdAt} />
      </TableCell>
      <TableCell>
        <div className="flex flex-col items-start gap-1">
          <StatusBadge meta={neurocommentStatusMeta[item.status]} />
          {item.status === 'rejected' && item.rejectReason && <span className="text-xs whitespace-normal text-muted-foreground">{rejectReasonLabel[item.rejectReason]}</span>}
          {item.needsReview && item.status === 'awaiting_approval' && <span className="text-xs text-warning">Не прошло проверку</span>}
          {item.status === 'failed' && item.error && <span className={cn('line-clamp-2 text-xs whitespace-normal text-destructive')}>{humanizeError(item.error)}</span>}
        </div>
      </TableCell>
    </TableRow>
  )
}
