'use client'

import { useState } from 'react'
import { PlusIcon, SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useStopWordSuggestions } from '@/lib/api/hooks'
import type { ID } from '@/lib/types'

export function StopWordSuggestions({ categoryId }: { categoryId: ID }) {
  const { data, error, isLoading, mutate } = useStopWordSuggestions(categoryId)
  const [picked, setPicked] = useState<string[]>([])
  const [saving, setSaving] = useState<string | null>(null)

  async function add(words: string[], key: string) {
    setSaving(key)
    try {
      const { added } = await api.addStopWords(categoryId, words)
      await revalidate('rules', 'categories', 'category', 'category-changes', 'stop-suggestions')
      setPicked((p) => p.filter((w) => !words.includes(w)))
      toast.success(added ? `Добавлено стоп-слов: ${added}` : 'Эти слова уже в стоп-листе')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(null)
    }
  }

  const toggle = (w: string) => setPicked((p) => (p.includes(w) ? p.filter((x) => x !== w) : [...p, w]))

  return (
    <Section
      title="Стоп-слова из 👎"
      description={
        data
          ? `Слова, частые в ${data.downTotal} отклонённых и редкие в ${data.upTotal} принятых заявках`
          : 'Слова, частые в отклонённых операторами заявках'
      }
      actions={
        picked.length > 0 && (
          <Button size="sm" onClick={() => add(picked, 'bulk')} disabled={saving !== null}>
            {saving === 'bulk' ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
            Добавить выбранные · {picked.length}
          </Button>
        )
      }
    >
      {error && <ErrorState error={error} onRetry={() => mutate()} />}
      {isLoading && !data && (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {data && data.suggestions.length === 0 && (
        <EmptyState
          icon={SparklesIcon}
          title={data.downTotal < 3 ? 'Мало отклонённых заявок' : 'Подходящих слов не нашлось'}
          description={
            data.downTotal < 3
              ? 'Подсказки появятся, когда операторы отметят 👎 хотя бы несколько заявок этой категории.'
              : 'Слова из отклонённых заявок так же часто встречаются в хороших — добавлять их в стоп-лист опасно.'
          }
        />
      )}
      {data && data.suggestions.length > 0 && (
        <ul className="flex flex-col divide-y">
          {data.suggestions.map((s) => {
            const id = `sw-${s.word}`
            return (
              <li key={s.word} className="flex items-start gap-3 px-4 py-2.5">
                <Checkbox id={id} checked={picked.includes(s.word)} onCheckedChange={() => toggle(s.word)} className="mt-0.5" />
                <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-sm font-medium">{s.word}</span>
                    <span className="text-xs text-muted-foreground tabular">
                      👎 {s.down} · 👍 {s.up}
                    </span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{s.example}</span>
                </label>
                <Button size="sm" variant="ghost" onClick={() => add([s.word], s.word)} disabled={saving !== null}>
                  {saving === s.word ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
                  В стоп-слова
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {data && data.suggestions.length > 0 && (
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">
          Стоп-слово ищется как часть текста: «кредит» отсечёт и «кредиты». Перед добавлением проверьте пример — слово не должно встречаться в нужных заявках.
        </p>
      )}
    </Section>
  )
}
