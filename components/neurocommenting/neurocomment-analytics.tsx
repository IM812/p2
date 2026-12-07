'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, Section } from '@/components/shared/page-header'
import { revalidate, useNeurocomment, useNeurocommentStats } from '@/lib/api/hooks'
import { formatNumber, formatPercent } from '@/lib/format'
import { rejectReasonLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import { BarChart3Icon } from 'lucide-react'
import { NcActivityChart } from './nc-activity-chart'
import { useCampaign } from './campaign-context'
import { DateRange, presetRange, Score } from './nc-shared'

export function NeurocommentAnalytics() {
  const [range, setRange] = useState(() => presetRange(30))
  const { id: campaignId, base } = useCampaign()
  const { data, error } = useNeurocommentStats({ ...range, campaignId })
  const { data: view } = useNeurocomment(campaignId)
  const t = data?.totals
  const attempts = t ? t.sent + t.failed : 0

  const metrics: { label: string; value: React.ReactNode; hint?: string }[] = t
    ? [
        { label: 'Найдено публикаций', value: formatNumber(t.found) },
        { label: 'Релевантных', value: formatNumber(t.relevant), hint: t.analyzed ? `${formatPercent(t.relevant, t.analyzed)} от проанализированных` : undefined },
        { label: 'Генераций', value: formatNumber(t.generated), hint: `${formatNumber(t.variants)} вариантов` },
        { label: 'Одобрено', value: formatNumber(t.approved) },
        { label: 'Опубликовано', value: formatNumber(t.sent) },
        { label: 'Успешных публикаций', value: attempts ? formatPercent(t.sent, attempts) : '—', hint: attempts ? `${formatNumber(t.failed)} с ошибкой` : 'Попыток не было' },
        { label: 'Средняя релевантность', value: t.avgRelevance ?? '—' },
        { label: 'Среднее качество', value: t.avgQuality ?? '—' },
        { label: 'Повторных генераций', value: formatNumber(t.regenerations) },
        { label: 'Отклонено', value: formatNumber(t.rejected) },
      ]
    : []

  const funnel = t
    ? [
        { label: 'Найдено', value: t.found },
        { label: 'Проанализировано', value: t.analyzed },
        { label: 'Подходит', value: t.relevant },
        { label: 'Сгенерировано', value: t.generated },
        { label: 'Одобрено', value: t.approved },
        { label: 'Опубликовано', value: t.sent },
      ]
    : []
  const top = Math.max(1, ...funnel.map((f) => f.value))

  return (
    <PageBody>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Аналитика нейрокомментинга</h2>
        <DateRange value={range} onChange={setRange} />
      </div>

      {error && !data ? (
        <ErrorState error={error} onRetry={() => revalidate('neurocomment-stats')} />
      ) : (
        <>
          <dl className="grid grid-cols-2 overflow-hidden rounded-xl border bg-card sm:grid-cols-3 lg:grid-cols-5">
            {(t ? metrics : Array.from({ length: 10 }, (_, i) => ({ label: String(i), value: null }))).map((m) => (
              <div key={m.label} className="flex flex-col gap-1 border-b border-r px-4 py-3">
                {t ? (
                  <>
                    <dt className="text-xs text-muted-foreground">{m.label}</dt>
                    <dd className="text-xl font-semibold tabular-nums">{m.value}</dd>
                    {'hint' in m && m.hint && <dd className="text-xs text-muted-foreground">{m.hint}</dd>}
                  </>
                ) : (
                  <>
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="h-7 w-12" />
                  </>
                )}
              </div>
            ))}
          </dl>

          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <Section title="Динамика">
              <div className="p-4">
                <NcActivityChart series={data?.series} height={260} />
              </div>
            </Section>
            <Section title="Воронка" description="Доля от найденных">
              {!t ? (
                <div className="flex flex-col gap-3 p-4">
                  {Array.from({ length: 6 }, (_, i) => (
                    <Skeleton key={i} className="h-7 w-full" />
                  ))}
                </div>
              ) : (
                <ol className="flex flex-col gap-3 p-4">
                  {funnel.map((f) => (
                    <li key={f.label} className="flex flex-col gap-1">
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span>{f.label}</span>
                        <span className="tabular-nums">
                          <span className="font-medium">{formatNumber(f.value)}</span>
                          {t.found > 0 && <span className="ml-1.5 text-xs text-muted-foreground">{formatPercent(f.value, t.found)}</span>}
                        </span>
                      </div>
                      <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <span className="block h-full rounded-full bg-primary" style={{ width: `${f.value ? Math.max(2, (f.value / top) * 100) : 0}%` }} />
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Section>
          </div>

          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <Section title="По источникам">
              <Table className="min-w-[40rem]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Канал</TableHead>
                    <TableHead className="text-right">Найдено</TableHead>
                    <TableHead className="text-right">Релевантных</TableHead>
                    <TableHead>Ср. релевантность</TableHead>
                    <TableHead className="text-right">Опубликовано</TableHead>
                    <TableHead className="text-right">Ошибок</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!data ? (
                    <TableSkeletonRows cols={6} rows={4} />
                  ) : data.bySource.length === 0 ? (
                    <TableEmptyRow cols={6}>
                      <EmptyState icon={BarChart3Icon} title="Нет источников" description="Добавьте каналы в разделе «Источники»." />
                    </TableEmptyRow>
                  ) : (
                    data.bySource.map((r) => (
                      <TableRow key={r.channelId}>
                        <TableCell className="max-w-56 truncate font-medium">
                          <Link href={`${base}/queue?channel=${r.channelId}`} className="hover:underline underline-offset-2">
                            {r.title}
                          </Link>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(r.found)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(r.relevant)}</TableCell>
                        <TableCell>
                          <Score value={r.avgRelevance} threshold={view?.settings.minRelevance} label="Средняя релевантность" />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(r.sent)}</TableCell>
                        <TableCell className={cn('text-right tabular-nums', r.failed > 0 && 'text-destructive')}>{formatNumber(r.failed)}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </Section>

            <Section title="Причины отклонения">
              {!data ? (
                <div className="flex flex-col gap-2 p-4">
                  {Array.from({ length: 3 }, (_, i) => (
                    <Skeleton key={i} className="h-5 w-full" />
                  ))}
                </div>
              ) : data.rejectReasons.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">За период ничего не отклонено.</p>
              ) : (
                <ul className="flex flex-col divide-y">
                  {data.rejectReasons.map((r) => (
                    <li key={r.reason} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                      <span className="text-pretty">{rejectReasonLabel[r.reason]}</span>
                      <span className="font-medium tabular-nums">{formatNumber(r.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </>
      )}
    </PageBody>
  )
}
