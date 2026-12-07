import { CheckIcon, CircleDashedIcon, XIcon, AlertTriangleIcon } from 'lucide-react'
import { stageLabel } from '@/lib/labels'
import type { PipelineStage, ProcessingResult } from '@/lib/types'
import { cn } from '@/lib/utils'

const ORDER: PipelineStage[] = ['received', 'filter', 'ai1', 'ai2', 'application']

type StepState = 'done' | 'failed' | 'error' | 'skipped'

export function stepStates(result: ProcessingResult): Record<PipelineStage, StepState> {
  const states = {} as Record<PipelineStage, StepState>
  let stopped = false
  for (const stage of ORDER) {
    if (stopped) {
      states[stage] = 'skipped'
      continue
    }
    if (result.failedStage === stage) {
      states[stage] = result.outcome === 'error' ? 'error' : 'failed'
      stopped = true
    } else {
      states[stage] = 'done'
    }
  }
  return states
}

/** Горизонтальная цепочка этапов обработки сообщения. */
export function PipelineTrace({ result, compact }: { result: ProcessingResult; compact?: boolean }) {
  const states = stepStates(result)
  return (
    <ol className={cn('flex flex-wrap items-center gap-y-2', compact ? 'gap-x-1' : 'gap-x-2')} aria-label="Этапы обработки">
      {ORDER.map((stage, i) => {
        const s = states[stage]
        const Icon = s === 'done' ? CheckIcon : s === 'failed' ? XIcon : s === 'error' ? AlertTriangleIcon : CircleDashedIcon
        return (
          <li key={stage} className="flex items-center gap-1.5">
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs font-medium',
                s === 'done' && 'border-success/25 bg-success-soft text-success',
                s === 'failed' && 'border-warning/30 bg-warning-soft text-warning',
                s === 'error' && 'border-destructive/25 bg-danger-soft text-destructive',
                s === 'skipped' && 'border-dashed text-muted-foreground',
              )}
            >
              <Icon aria-hidden className="size-3" />
              {stageLabel[stage]}
              <span className="sr-only">
                {s === 'done' ? ' — пройден' : s === 'failed' ? ' — отклонено' : s === 'error' ? ' — ошибка' : ' — не выполнялся'}
              </span>
            </span>
            {i < ORDER.length - 1 && <span aria-hidden className="h-px w-3 bg-border" />}
          </li>
        )
      })}
    </ol>
  )
}
