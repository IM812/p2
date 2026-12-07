'use client'

import { TriangleAlertIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useChatLossReport } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { RelativeTime } from '@/components/shared/primitives'

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular-nums">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

function DayBars({ daily }: { daily: { day: string; count: number }[] }) {
  const max = Math.max(1, ...daily.map((d) => d.count))
  return (
    <div className="flex h-12 items-end gap-1" role="img" aria-label={`Потери чатов по дням: ${daily.map((d) => d.count).join(', ')}`}>
      {daily.map((d) => (
        <div key={d.day} className="flex h-full flex-1 flex-col justify-end" title={`${d.day}: ${d.count}`}>
          <div
            className={cn('w-full rounded-sm', d.count > 0 ? 'bg-foreground/70' : 'bg-muted')}
            style={{ height: `${Math.max(8, (d.count / max) * 100)}%` }}
          />
        </div>
      ))}
    </div>
  )
}

export function ChatLossCard() {
  const { data } = useChatLossReport()
  if (!data) return null
  const worst = data.accounts.filter((a) => a.lost24 > 0).slice(0, 4)
  return (
    <section
      aria-label="Потерянные чаты"
      className={cn('flex flex-col gap-4 rounded-lg border bg-card p-4', data.spike && 'border-destructive/50')}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          <Stat label="Потеряно за сутки" value={formatNumber(data.lost24)} hint={`обычно ~${data.usualPerDay.toFixed(1)} в сутки`} />
          <Stat label="За неделю" value={formatNumber(data.lost7)} />
        </div>
        <div className="w-full sm:w-48">
          <DayBars daily={data.daily} />
          <span className="mt-1 block text-xs text-muted-foreground">Последние 7 дней</span>
        </div>
      </div>
      {data.spike && (
        <p className="flex items-start gap-2 text-sm text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{data.spike}</span>
        </p>
      )}
      {worst.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {worst.map((a) => (
            <li key={a.accountId} className="flex items-center justify-between gap-3">
              <span className="truncate">{a.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {a.lost24} за сутки · из {formatNumber(a.chats + a.lost24)} чатов
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.recent.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Какие чаты потеряны</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {data.recent.map((c, i) => (
              <li key={`${c.at}-${i}`} className="flex items-center justify-between gap-3">
                <span className="truncate">{c.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {c.accountName} · <RelativeTime iso={c.at} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
