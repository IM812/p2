'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowRightIcon, HistoryIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { PageBody, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { revalidate, useAccounts, useNeurocomment, useNeurocommentStats } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import { NcActivityChart } from './nc-activity-chart'
import { useCampaign } from './campaign-context'
import { DateRange, EventList, presetRange } from './nc-shared'

export function NeurocommentOverview() {
  const [range, setRange] = useState(() => presetRange(7))
  const { id: campaignId, base } = useCampaign()
  const { data: view } = useNeurocomment(campaignId)
  const { data: accounts } = useAccounts()
  const { data, error } = useNeurocommentStats({ ...range, campaignId })
  const t = data?.totals

  const selected = new Set(view?.accountIds ?? [])
  const activeAccounts = accounts?.filter((a) => selected.has(a.id) && a.status === 'active').length
  const activeChannels = view?.channels.filter((c) => c.enabled).length

  const metrics = [
    { label: 'Обработано публикаций', value: t?.analyzed },
    { label: 'Подходящих', value: t?.relevant },
    { label: 'Сгенерировано', value: t?.generated },
    { label: 'Одобрено', value: t?.approved },
    { label: 'Опубликовано', value: t?.sent },
    { label: 'Ошибок', value: t?.failed, danger: (t?.failed ?? 0) > 0 },
  ]

  return (
    <PageBody>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Показатели за период</h2>
        <DateRange value={range} onChange={setRange} />
      </div>

      {error && !data ? (
        <ErrorState error={error} onRetry={() => revalidate('neurocomment-stats')} />
      ) : (
        <>
          <dl className="grid grid-cols-2 overflow-hidden rounded-xl border bg-card sm:grid-cols-3 xl:grid-cols-6">
            {metrics.map((m) => (
              <div key={m.label} className="flex flex-col gap-1 border-b border-r px-4 py-3 last:border-r-0">
                <dt className="text-xs text-muted-foreground">{m.label}</dt>
                <dd className={cn('text-xl font-semibold tabular-nums', m.danger && 'text-destructive')}>
                  {m.value === undefined ? <Skeleton className="h-7 w-10" /> : formatNumber(m.value)}
                </dd>
              </div>
            ))}
          </dl>

          {(view?.stats.awaitingApproval ?? 0) > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3">
              <p className="text-sm">
                <span className="font-medium tabular-nums">{view?.stats.awaitingApproval}</span>{' '}
                {view?.stats.awaitingApproval === 1 ? 'комментарий ждёт' : 'комментариев ждут'} вашего подтверждения перед публикацией.
              </p>
              <Button size="sm" variant="outline" render={<Link href={`${base}/queue?status=awaiting_approval`} />} nativeButton={false}>
                Перейти к модерации
                <ArrowRightIcon data-icon="inline-end" />
              </Button>
            </div>
          )}

          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
            <Section title="Активность" description="Найденные, подходящие, сгенерированные и опубликованные по времени">
              <div className="p-4">
                <NcActivityChart series={data?.series} />
              </div>
            </Section>

            <Section title="Состояние системы">
              <dl className="flex flex-col divide-y text-sm">
                {[
                  { label: 'Обработка', value: view ? (view.settings.enabled ? 'Включена' : 'Выключена') : undefined },
                  { label: 'Режим публикации', value: view ? (view.settings.mode === 'auto' ? 'Автоматический' : 'Модерация') : undefined },
                  { label: 'Активные аккаунты', value: view && activeAccounts !== undefined ? `${activeAccounts} из ${view.accountIds.length}` : undefined },
                  { label: 'Каналы-источники', value: view ? `${activeChannels} из ${view.channels.length}` : undefined },
                  { label: 'Языковая модель', value: view ? (view.aiProblem ? 'Не настроена' : 'Подключена') : undefined, danger: !!view?.aiProblem },
                  { label: 'В обработке сейчас', value: view ? formatNumber(view.stats.pending) : undefined },
                  { label: 'Порог релевантности', value: view ? String(view.settings.minRelevance) : undefined },
                  { label: 'Последняя активность', value: data ? data.lastActivityAt ? <RelativeTime iso={data.lastActivityAt} /> : 'Ещё не было' : undefined },
                ].map((r) => (
                  <div key={r.label} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <dt className="text-muted-foreground">{r.label}</dt>
                    <dd className={cn('text-right font-medium', r.danger && 'text-destructive')}>{r.value ?? <Skeleton className="h-4 w-16" />}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          </div>

          <Section
            title="Последние операции"
            description="Журнал всех этапов обработки за период"
            actions={
              <Button size="sm" variant="ghost" render={<Link href={`${base}/queue`} />} nativeButton={false}>
                Вся очередь
              </Button>
            }
          >
            {!data ? (
              <div className="flex flex-col gap-2 p-4">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : data.events.length === 0 ? (
              <EmptyState icon={HistoryIcon} title="Операций за период не было" description="Когда в подключённых каналах выйдут новые посты, здесь появится каждый шаг их обработки." />
            ) : (
              <EventList events={data.events} showChannel linkItems />
            )}
          </Section>
        </>
      )}
    </PageBody>
  )
}
