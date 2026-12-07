'use client'

import Link from 'next/link'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { RelativeTime } from '@/components/shared/primitives'
import { neurocommentStageLabel } from '@/lib/labels'
import type { NeurocommentEvent } from '@/lib/neurocomment'
import { cn } from '@/lib/utils'
import { useCampaign } from './campaign-context'

/** 0–100 score with a hairline bar; colour says pass / borderline / fail against the threshold. */
export function Score({ value, threshold, className, label }: { value: number | null; threshold?: number; className?: string; label?: string }) {
  if (value === null) return <span className={cn('text-xs text-muted-foreground', className)}>—</span>
  const tone = threshold === undefined ? 'text-foreground' : value >= threshold ? 'text-success' : value >= threshold - 15 ? 'text-warning' : 'text-destructive'
  const bar = threshold === undefined ? 'bg-foreground/60' : value >= threshold ? 'bg-success' : value >= threshold - 15 ? 'bg-warning' : 'bg-destructive'
  return (
    <span className={cn('inline-flex items-center gap-2', className)} aria-label={label ? `${label}: ${value} из 100` : `${value} из 100`}>
      <span className={cn('w-7 text-right text-sm font-medium tabular-nums', tone)}>{value}</span>
      <span aria-hidden className="h-1 w-10 overflow-hidden rounded-full bg-muted">
        <span className={cn('block h-full rounded-full', bar)} style={{ width: `${Math.max(2, value)}%` }} />
      </span>
    </span>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export function presetRange(days: number) {
  const to = new Date()
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  return { from: localDate(from), to: localDate(to) }
}

const PRESETS = [
  { value: '1', label: 'Сегодня' },
  { value: '7', label: '7 дней' },
  { value: '30', label: '30 дней' },
]

export function DateRange({ value, onChange }: { value: { from: string; to: string }; onChange: (v: { from: string; to: string }) => void }) {
  const active = PRESETS.find((p) => {
    const r = presetRange(Number(p.value))
    return r.from === value.from && r.to === value.to
  })?.value
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup value={active ? [active] : []} onValueChange={(v) => v[0] && onChange(presetRange(Number(v[0])))} variant="outline" size="sm" spacing={0} aria-label="Период">
        {PRESETS.map((p) => (
          <ToggleGroupItem key={p.value} value={p.value} className="px-2.5 text-xs">
            {p.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="flex items-center gap-1.5">
        <Input
          type="date"
          aria-label="Период с"
          className="h-7 w-36 text-xs"
          value={value.from}
          max={value.to}
          onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })}
        />
        <span aria-hidden className="text-xs text-muted-foreground">
          –
        </span>
        <Input
          type="date"
          aria-label="Период по"
          className="h-7 w-36 text-xs"
          value={value.to}
          min={value.from}
          max={localDate(new Date())}
          onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })}
        />
      </div>
    </div>
  )
}

const LEVEL_DOT: Record<NeurocommentEvent['level'], string> = { info: 'bg-muted-foreground/50', warning: 'bg-warning', error: 'bg-destructive' }

export function EventList({ events, showChannel = false, linkItems = false }: { events: NeurocommentEvent[]; showChannel?: boolean; linkItems?: boolean }) {
  const { base } = useCampaign()
  return (
    <ol className="flex flex-col divide-y">
      {events.map((e) => (
        <li key={e.id} className="flex items-start gap-3 px-4 py-2.5">
          <span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', LEVEL_DOT[e.level])} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className={cn('text-sm text-pretty', e.level === 'error' && 'text-destructive')}>
              {linkItems && e.commentId ? (
                <Link href={`${base}/queue/${e.commentId}`} className="hover:underline underline-offset-2">
                  {e.message}
                </Link>
              ) : (
                e.message
              )}
            </p>
            <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
              <span>{neurocommentStageLabel[e.stage]}</span>
              {showChannel && e.channelTitle && <span className="truncate">{e.channelTitle}</span>}
            </p>
          </div>
          <RelativeTime iso={e.createdAt} className="shrink-0 text-xs text-muted-foreground" />
        </li>
      ))}
    </ol>
  )
}
