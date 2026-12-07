import { cn } from '@/lib/utils'
import type { StatusMeta, Tone } from '@/lib/labels'

const toneClass: Record<Tone, string> = {
  success: 'bg-success-soft text-success border-success/20',
  warning: 'bg-warning-soft text-warning border-warning/25',
  danger: 'bg-danger-soft text-destructive border-destructive/20',
  info: 'bg-info-soft text-info border-info/20',
  neutral: 'bg-muted text-muted-foreground border-border',
  accent: 'bg-accent text-accent-foreground border-primary/20',
}

const dotClass: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  info: 'bg-info',
  neutral: 'bg-neutral',
  accent: 'bg-primary',
}

export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', dotClass[tone], className)} />
}

export function StatusBadge({ meta, className }: { meta: StatusMeta; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap',
        toneClass[meta.tone],
        className,
      )}
    >
      <StatusDot tone={meta.tone} />
      {meta.label}
    </span>
  )
}

export function toneTextClass(tone: Tone) {
  return {
    success: 'text-success',
    warning: 'text-warning',
    danger: 'text-destructive',
    info: 'text-info',
    neutral: 'text-muted-foreground',
    accent: 'text-primary',
  }[tone]
}
