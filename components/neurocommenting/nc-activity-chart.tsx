'use client'

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import type { NeurocommentStats } from '@/lib/neurocomment'

const config = {
  found: { label: 'Найдено', color: 'var(--chart-4)' },
  relevant: { label: 'Подходит', color: 'var(--chart-2)' },
  generated: { label: 'Сгенерировано', color: 'var(--chart-3)' },
  sent: { label: 'Опубликовано', color: 'var(--chart-1)' },
} satisfies ChartConfig

export function NcActivityChart({ series, height = 240 }: { series: NeurocommentStats['series'] | undefined; height?: number }) {
  if (!series) return <Skeleton className="w-full" style={{ height }} />
  return (
    <ChartContainer config={config} className="w-full" style={{ height }}>
      <BarChart data={series} margin={{ top: 8, right: 4, left: -12, bottom: 0 }} barGap={1}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} minTickGap={16} fontSize={11} />
        <YAxis tickLine={false} axisLine={false} width={40} fontSize={11} allowDecimals={false} />
        <ChartTooltip cursor={{ fill: 'var(--muted)' }} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        {(Object.keys(config) as (keyof typeof config)[]).map((k) => (
          <Bar key={k} dataKey={k} fill={`var(--color-${k})`} radius={[2, 2, 0, 0]} maxBarSize={12} isAnimationActive={false} />
        ))}
      </BarChart>
    </ChartContainer>
  )
}
