import { CheckCircle2Icon, CircleAlertIcon, ClockIcon, TriangleAlertIcon } from 'lucide-react'
import { Section } from '@/components/shared/page-header'
import { cn } from '@/lib/utils'

export type CheckState = 'ok' | 'warn' | 'bad' | 'wait'

export interface CheckItem {
  state: CheckState
  title: string
  detail?: React.ReactNode
  /** Extra lines under the detail: one entry per channel, task error, etc. */
  lines?: React.ReactNode[]
}

const ICON = {
  ok: { icon: CheckCircle2Icon, className: 'text-chart-2', label: 'Работает' },
  warn: { icon: TriangleAlertIcon, className: 'text-warning', label: 'Внимание' },
  bad: { icon: CircleAlertIcon, className: 'text-destructive', label: 'Не работает' },
  wait: { icon: ClockIcon, className: 'text-muted-foreground', label: 'Ожидание' },
} as const

/** A live "what is happening now" list: every row says whether a step works and why not. */
export function StatusChecklist({ title, description, items }: { title: string; description?: string; items: CheckItem[] }) {
  return (
    <Section title={title} description={description} bodyClassName="p-0">
      <ul className="flex flex-col divide-y">
        {items.map((item) => {
          const { icon: Icon, className, label } = ICON[item.state]
          return (
            <li key={item.title} className="flex items-start gap-3 px-4 py-3">
              <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', className)} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-sm font-medium">
                  {item.title}
                  <span className="sr-only"> — {label}</span>
                </p>
                {item.detail && <p className="text-xs text-pretty text-muted-foreground">{item.detail}</p>}
                {item.lines?.length ? (
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {item.lines.map((line, i) => (
                      <li key={i} className="text-xs text-pretty text-muted-foreground">
                        {line}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </Section>
  )
}
