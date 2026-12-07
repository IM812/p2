import Link from 'next/link'
import { ArrowDownIcon, type LucideIcon } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusDot } from '@/components/shared/status-badge'
import type { Tone } from '@/lib/labels'
import { cn } from '@/lib/utils'

const tileClass: Record<Tone, string> = {
  accent: 'bg-accent text-primary',
  info: 'bg-info-soft text-info',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-destructive',
  neutral: 'bg-muted text-muted-foreground',
}

export function IconTile({ icon: Icon, tone = 'accent', className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', tileClass[tone], className)}>
      <Icon aria-hidden className="size-[18px]" />
    </span>
  )
}

export interface FlowNodeProps {
  icon: LucideIcon
  title: string
  subtitle?: React.ReactNode
  value?: React.ReactNode
  hint?: React.ReactNode
  /** Доля от 0 до 1 — рисует полосу прохождения этапа. */
  share?: number
  tone?: Tone
  status?: Tone
  statusLabel?: string
  href?: string
  loading?: boolean
  highlight?: boolean
  className?: string
}

export function FlowNode({
  icon,
  title,
  subtitle,
  value,
  hint,
  share,
  tone = 'accent',
  status,
  statusLabel,
  href,
  loading,
  highlight,
  className,
}: FlowNodeProps) {
  const body = (
    <>
      <div className="flex items-start gap-3">
        <IconTile icon={icon} tone={tone} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[13px] leading-snug font-semibold text-balance">{title}</span>
          {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
        </div>
        {status && (
          <span className="flex shrink-0 items-center gap-1.5 pt-1 text-[11px] text-muted-foreground">
            <StatusDot tone={status} className={cn(status === 'success' && 'shadow-[0_0_0_3px] shadow-success/15')} />
            {statusLabel && <span className="hidden sm:inline">{statusLabel}</span>}
          </span>
        )}
      </div>
      {(value !== undefined || loading) && (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            {loading ? (
              <Skeleton className="h-7 w-16" />
            ) : (
              <span className="truncate text-2xl font-semibold tracking-tight tabular">{value}</span>
            )}
            {hint && !loading && <span className="shrink-0 text-xs text-muted-foreground tabular">{hint}</span>}
          </div>
          {share !== undefined && (
            <span aria-hidden className="flex h-1 overflow-hidden rounded-full bg-muted">
              <span
                className={cn('h-full rounded-full', highlight ? 'bg-primary' : 'bg-chart-2')}
                style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }}
              />
            </span>
          )}
        </div>
      )}
    </>
  )

  const cls = cn(
    'flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs outline-none transition-[border-color,box-shadow]',
    highlight && 'border-primary/30 ring-1 ring-primary/10',
    href && 'hover:border-primary/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring',
    className,
  )

  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

/** Соединитель между узлами. По умолчанию вертикальный; `responsive` поворачивает его горизонтально на lg. */
export function FlowArrow({
  label,
  direction = 'down',
  responsive,
  className,
}: {
  label?: string
  direction?: 'down' | 'up'
  responsive?: boolean
  className?: string
}) {
  return (
    <div
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center gap-2 py-1 text-muted-foreground',
        responsive && 'lg:px-0.5 lg:py-0',
        className,
      )}
    >
      <span
        className={cn(
          'flex size-6 items-center justify-center rounded-full border bg-card shadow-xs',
          direction === 'up' && 'rotate-180',
          responsive && 'lg:-rotate-90',
        )}
      >
        <ArrowDownIcon className="size-3.5" />
      </span>
      {label && <span className={cn('text-[11px] font-medium', responsive && 'lg:hidden')}>{label}</span>}
    </div>
  )
}
