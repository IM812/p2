'use client'

import { Skeleton } from '@/components/ui/skeleton'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { useAiUsage } from '@/lib/api/hooks'
import type { AiUsageBucket } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'

function money(v: number | null, currency: string) {
  if (v === null) return '—'
  return `${v.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`
}

function Bucket({ title, b, currency }: { title: string; b: AiUsageBucket; currency: string }) {
  const share = b.calls + b.cached > 0 ? Math.round((b.cached / (b.calls + b.cached)) * 100) : 0
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
      <span className="text-xs font-medium text-muted-foreground">{title}</span>
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-2xl font-semibold tabular-nums">
          {b.estimated && b.spend !== null ? '≈ ' : ''}
          {money(b.spend, currency)}
        </span>
        <span className="text-xs text-muted-foreground">{b.estimated ? 'по токенам и прайсу' : 'потрачено'}</span>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div className="flex flex-col">
          <dt className="text-xs text-muted-foreground">Вызовов</dt>
          <dd className="font-mono tabular-nums">{formatNumber(b.calls)}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-xs text-muted-foreground">Из кэша</dt>
          <dd className="font-mono tabular-nums">
            {formatNumber(b.cached)}
            {share > 0 && <span className="text-xs text-muted-foreground">{` · ${share}%`}</span>}
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-xs text-muted-foreground">Сэкономлено</dt>
          <dd className="font-mono tabular-nums text-success">{b.saved === null ? '—' : `≈ ${money(b.saved, currency)}`}</dd>
        </div>
      </dl>
    </div>
  )
}

export function AiUsageSection() {
  const { data } = useAiUsage()
  return (
    <Section
      title="Расход на AI"
      description={
        data?.balanceSupported === false
          ? 'Провайдер не отдаёт баланс — считаем по токенам и прайсу моделей'
          : data?.balanceError
            ? `Баланс не получен (${data.balanceError}) — считаем по токенам и прайсу моделей`
            : 'Деньги считаются по изменению баланса провайдера, а до первых замеров — по токенам и прайсу; повторы текста не уходят в AI'
      }
      actions={
        data?.balance !== null && data?.balance !== undefined ? (
          <div className="flex flex-col items-end text-right">
            <span className="font-mono text-sm tabular-nums">{money(data.balance, data.currency)}</span>
            <span className="text-[11px] text-muted-foreground">
              баланс · <RelativeTime iso={data.balanceAt} />
            </span>
          </div>
        ) : null
      }
    >
      {!data ? (
        <Skeleton className="m-4 h-28" />
      ) : (
        <div className="flex flex-col divide-y sm:flex-row sm:divide-x sm:divide-y-0">
          <Bucket title="Сегодня" b={data.today} currency={data.currency} />
          <Bucket title="С начала месяца" b={data.month} currency={data.currency} />
        </div>
      )}
    </Section>
  )
}
