'use client'

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import type { FunnelStats, SeriesPoint } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'

const config = {
  received: { label: 'Входящие', color: 'var(--chart-4)' },
  passedFilter: { label: 'Прошли фильтр', color: 'var(--chart-2)' },
  applications: { label: 'Заявки', color: 'var(--chart-1)' },
} satisfies ChartConfig

export function ActivityChart({ series, height = 240 }: { series: SeriesPoint[] | undefined; height?: number }) {
  if (!series) return <Skeleton className="w-full" style={{ height }} />
  return (
    <ChartContainer config={config} className="w-full" style={{ height }}>
      <BarChart data={series} margin={{ top: 8, right: 4, left: -12, bottom: 0 }} barGap={1}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} minTickGap={16} fontSize={11} />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={48}
          fontSize={11}
          allowDecimals={false}
          tickFormatter={(v: number) => (v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.0', '')}k` : String(v))}
        />
        <ChartTooltip cursor={{ fill: 'var(--muted)' }} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="received" fill="var(--color-received)" radius={[2, 2, 0, 0]} maxBarSize={14} isAnimationActive={false} />
        <Bar dataKey="passedFilter" fill="var(--color-passedFilter)" radius={[2, 2, 0, 0]} maxBarSize={14} isAnimationActive={false} />
        <Bar dataKey="applications" fill="var(--color-applications)" radius={[2, 2, 0, 0]} maxBarSize={14} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  )
}

/** Воронка: каждая ступень показывает долю от входящих и конверсию от предыдущего этапа. */
export function Funnel({ funnel }: { funnel: FunnelStats | undefined }) {
  if (!funnel) {
    return (
      <div className="flex flex-col gap-3 p-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    )
  }
  const steps = [
    { label: 'Получено сообщений', value: funnel.received },
    { label: 'Прошли фильтрацию', value: funnel.passedFilter },
    { label: 'Прошли AI-проверку № 1', value: funnel.passedAi1 },
    { label: 'Создано заявок', value: funnel.applications },
  ]
  return (
    <ol className="flex flex-col gap-3 p-4">
      {steps.map((s, i) => {
        const width = funnel.received ? Math.max(2, (s.value / funnel.received) * 100) : 0
        const prev = i > 0 ? steps[i - 1].value : null
        return (
          <li key={s.label} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-muted-foreground">{s.label}</span>
              <span className="flex items-baseline gap-2 tabular">
                <span className="font-medium text-foreground">{formatNumber(s.value)}</span>
                {prev !== null && (
                  <span className="w-12 text-right text-xs text-muted-foreground" title="Конверсия от предыдущего этапа">
                    {formatPercent(s.value, prev)}
                  </span>
                )}
                {prev === null && <span className="w-12" />}
              </span>
            </div>
            <div className="h-2 rounded-sm bg-muted" aria-hidden>
              <div className="h-full rounded-sm bg-primary" style={{ width: `${width}%`, opacity: 1 - i * 0.18 }} />
            </div>
          </li>
        )
      })}
      <li className="flex items-center justify-between border-t pt-3 text-[13px]">
        <span className="text-muted-foreground">Ошибки обработки</span>
        <span className={funnel.errors > 0 ? 'font-medium text-destructive tabular' : 'tabular'}>{formatNumber(funnel.errors)}</span>
      </li>
    </ol>
  )
}
