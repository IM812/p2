'use client'

import { useState } from 'react'
import { ListPlusIcon, ThumbsDownIcon, ThumbsUpIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useFeedback } from '@/lib/api/hooks'
import type { FeedbackView } from '@/lib/api/service'
import type { ID } from '@/lib/types'

const clip = (t: string, n = 400) => (t.length > n ? `${t.slice(0, n)}…` : t)

/** Formats corrections as few-shot examples appended to the qualification prompt. */
export function examplesBlock(items: FeedbackView[]) {
  const lines = items.map((f) => `- «${clip(f.text.replace(/\s+/g, ' ').trim(), 300)}» → ${f.humanRelevant ? 'relevant: true (это заявка)' : 'relevant: false (не заявка)'}`)
  return `\n\nПримеры, проверенные оператором (решение оператора важнее твоего):\n${lines.join('\n')}`
}

function Verdict({ relevant, who }: { relevant: boolean | null; who: string }) {
  if (relevant === null) return <span className="text-xs text-muted-foreground">{`${who}: —`}</span>
  const Icon = relevant ? ThumbsUpIcon : ThumbsDownIcon
  return (
    <span className="inline-flex items-center gap-1 text-xs">
      <Icon aria-hidden className={relevant ? 'size-3.5 text-success' : 'size-3.5 text-destructive'} />
      {`${who}: ${relevant ? 'заявка' : 'не заявка'}`}
    </span>
  )
}

export function FeedbackList({ categoryId, onAddExamples }: { categoryId: ID; onAddExamples: (block: string) => void }) {
  const { data, error, mutate } = useFeedback(categoryId)
  const [picked, setPicked] = useState<Set<ID>>(new Set())

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-64 w-full" />

  const corrections = data.filter((f) => f.aiRelevant !== f.humanRelevant)
  const confirmed = data.length - corrections.length

  async function remove(id: ID) {
    try {
      await api.deleteFeedback(id)
      await revalidate('feedback')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  function addPicked() {
    const items = corrections.filter((f) => picked.has(f.id))
    if (!items.length) return
    onAddExamples(examplesBlock(items))
    setPicked(new Set())
    toast.success(`${items.length} пример(ов) добавлено в черновик квалификации — проверьте и сохраните`)
  }

  return (
    <Section
      title="Исправления оператора"
      description={`👍 и 👎 под сообщениями бота главнее AI. Такой же текст больше не уходит в AI. Совпало с AI: ${confirmed}.`}
      actions={
        corrections.length > 0 && (
          <Button size="sm" variant="outline" disabled={!picked.size} onClick={addPicked}>
            <ListPlusIcon data-icon="inline-start" />
            {`В промпт${picked.size ? ` (${picked.size})` : ''}`}
          </Button>
        )
      }
    >
      {corrections.length === 0 ? (
        <EmptyState
          icon={ThumbsUpIcon}
          title="Исправлений пока нет"
          description="Поставьте 👍 на сообщение, которое AI отклонил, или 👎 на ошибочную заявку в группе бота. Боту нужны права администратора, чтобы видеть реакции."
        />
      ) : (
        <ul className="flex flex-col divide-y">
          {corrections.map((f) => (
            <li key={f.id} className="flex gap-3 p-4">
              <Checkbox
                aria-label="Выбрать как пример"
                className="mt-0.5"
                checked={picked.has(f.id)}
                onCheckedChange={(v) =>
                  setPicked((s) => {
                    const n = new Set(s)
                    if (v) n.add(f.id)
                    else n.delete(f.id)
                    return n
                  })
                }
              />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Verdict relevant={f.humanRelevant} who={f.reactedBy ?? 'Оператор'} />
                  <Verdict relevant={f.aiRelevant} who="AI" />
                  {f.chatTitle && <Badge variant="outline" className="max-w-56 truncate">{f.chatTitle}</Badge>}
                  <RelativeTime iso={f.createdAt} className="ml-auto text-xs text-muted-foreground" />
                </div>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{clip(f.text)}</p>
                {f.aiReason && <p className="text-xs leading-relaxed text-muted-foreground">{`AI объяснил: ${f.aiReason}`}</p>}
              </div>
              <Button size="icon-sm" variant="ghost" aria-label="Удалить исправление" onClick={() => void remove(f.id)}>
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
