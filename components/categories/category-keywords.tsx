'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { FilterTester } from '@/components/filters/filter-tester'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { TokenEditor } from '@/components/shared/token-editor'
import { api, errorMessage, revalidate, useRules } from '@/lib/api/hooks'
import { matchModeLabel, ruleTypeMeta } from '@/lib/labels'
import type { FilterDraft } from '@/lib/api/insights'
import type { FilterRule, FilterRuleType, ID } from '@/lib/types'
import { FilterDryRun } from './filter-dry-run'

const KEYWORD_TYPES: FilterRuleType[] = ['include_any', 'include_all', 'exclude_any']

const PLACEHOLDERS: Record<FilterRuleType, string> = {
  include_any: 'Слово, маска «прод*» или связка «помоч + бойц|фронт»',
  include_all: 'Обязательное слово или маска «iphone 1?»',
  exclude_any: 'Стоп-слово или маска «реклам*»',
}

/** One list per rule type. Without an existing rule, the first save creates it with default settings. */
function WordListCard({
  categoryId,
  type,
  rule,
  onDraft,
}: {
  categoryId: ID
  type: FilterRuleType
  rule?: FilterRule
  onDraft?: (draft: FilterDraft & { dirty: boolean }) => void
}) {
  const saved = rule?.values ?? []
  const [values, setLocalValues] = useState(saved)
  const setValues = (next: string[]) => {
    setLocalValues(next)
    onDraft?.({ ruleId: rule?.id ?? null, type, values: next, dirty: next.join('\u0000') !== saved.join('\u0000') })
  }
  const [saving, setSaving] = useState(false)
  const dirty = values.join('\u0000') !== saved.join('\u0000')
  const meta = ruleTypeMeta[type]

  async function save() {
    setSaving(true)
    try {
      if (rule && values.length === 0) {
        await api.deleteRule(rule.id)
        await revalidate('rules', 'categories', 'category', 'category-changes')
        onDraft?.({ ruleId: rule.id, type, values, dirty: false })
        toast.success(`Список «${rule.name}» очищен`)
        return
      }
      if (rule) {
        await api.updateRule(rule.id, { values })
      } else {
        await api.createRule({ name: meta.label, categoryId, chatId: null, type, matchMode: 'substring', values, priority: 50, active: true })
      }
      await revalidate('rules', 'categories', 'category', 'category-changes')
      onDraft?.({ ruleId: rule?.id ?? null, type, values, dirty: false })
      toast.success(`Список «${rule?.name ?? meta.label}» сохранён`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{rule?.name ?? meta.label}</span>
            {rule && rule.name !== meta.label && <Badge variant={type === 'exclude_any' ? 'destructive' : 'secondary'}>{meta.label}</Badge>}
            {rule && !rule.active && <Badge variant="outline">Выключено</Badge>}
            {rule?.chatId && <Badge variant="outline">Только для одного чата</Badge>}
          </div>
          <span className="text-xs text-muted-foreground text-pretty">
            {meta.hint}
            {rule ? ` Совпадение: ${matchModeLabel[rule.matchMode].toLowerCase()}.` : ''}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {values.length > 0 && (
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setValues([])} disabled={saving}>
              Очистить
            </Button>
          )}
          {dirty && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setValues(saved)} disabled={saving}>
                Отменить
              </Button>
              <Button size="sm" onClick={save} disabled={saving || (!rule && values.length === 0)}>
                {saving && <Spinner data-icon="inline-start" />}
                Сохранить
              </Button>
            </>
          )}
        </div>
      </div>
      {rule && dirty && values.length === 0 && (
        <p className="text-xs text-muted-foreground text-pretty">
          Список пуст: после сохранения правило «{rule.name}» будет удалено вместе с его настройками. Новые значения создадут его заново.
        </p>
      )}
      <TokenEditor
        id={`word-list-${categoryId}-${rule?.id ?? type}`}
        values={values}
        onChange={setValues}
        tone={type === 'exclude_any' ? 'exclude' : 'default'}
        placeholder={PLACEHOLDERS[type]}
      />
    </div>
  )
}

export function CategoryWordLists({
  categoryId,
  description,
  onDraft,
}: {
  categoryId: ID
  description?: string
  onDraft?: (key: string, draft: FilterDraft & { dirty: boolean }) => void
}) {
  const { data: rules, error, isLoading, mutate } = useRules({ categoryId })
  const [showInactive, setShowInactive] = useState(false)

  // Disabled lists are kept for history but do not filter anything, so they stay folded away by default.
  const inactiveCount = (rules ?? []).filter((r) => KEYWORD_TYPES.includes(r.type) && !r.active).length
  const slotsOf = (types: FilterRuleType[]) =>
    types.flatMap((type): { type: FilterRuleType; rule?: FilterRule }[] => {
      const ofType = (rules ?? []).filter((r) => r.type === type && (showInactive || r.active)).sort((a, b) => a.priority - b.priority)
      return ofType.length ? ofType.map((rule) => ({ type, rule })) : [{ type, rule: undefined }]
    })

  const renderSlots = (types: FilterRuleType[]) => (
    <div className="flex flex-col divide-y">
      {slotsOf(types).map(({ type, rule }) => (
        <WordListCard
          key={rule ? `${rule.id}-${rule.values.join('|')}` : `new-${type}`}
          categoryId={categoryId}
          type={type}
          rule={rule}
          onDraft={onDraft ? (d) => onDraft(rule?.id ?? `new-${type}`, d) : undefined}
        />
      ))}
    </div>
  )

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (isLoading && !rules) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-28 w-full rounded-2xl" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Section
        title={
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-success" />
            Ключевые слова — что ищем
          </span>
        }
        description={description ?? 'Сообщение проходит, если в нём есть хотя бы одно значение из списка. Впишите слова и нажмите «Сохранить» у списка.'}
        actions={
          inactiveCount > 0 ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowInactive((v) => !v)}>
              {showInactive ? 'Скрыть выключенные' : `Выключенные списки: ${inactiveCount}`}
            </Button>
          ) : undefined
        }
      >
        {renderSlots(['include_any', 'include_all'])}
      </Section>
      <Section
        title={
          <span className="flex items-center gap-2">
            <span aria-hidden className="size-2 rounded-full bg-destructive" />
            Стоп-слова — что отсекаем
          </span>
        }
        description="Если в сообщении есть любое из этих значений, оно отбрасывается, даже если подошло по ключевым словам."
      >
        {renderSlots(['exclude_any'])}
      </Section>
      <SyntaxHelp />
    </div>
  )
}

function SyntaxHelp() {
  const rows: [string, string][] = [
    ['сбор', 'целое слово или фраза'],
    ['пожертв*', 'маска: пожертвовать, пожертвую, пожертвование…'],
    ['помочь + бойцам|фронту', 'связка: «помочь» И («бойцам» ИЛИ «фронту») в одном сообщении'],
    ['iphone 1?', 'один любой символ: iphone 13, iphone 15'],
  ]
  return (
    <details className="glass group rounded-2xl border">
      <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Как записывать значения
        <span className="ml-2 text-xs font-normal text-muted-foreground">маски, связки «+» и варианты «|»</span>
      </summary>
      <dl className="grid gap-px border-t bg-border sm:grid-cols-2">
        {rows.map(([example, meaning]) => (
          <div key={example} className="flex flex-col gap-0.5 bg-card px-4 py-2.5">
            <dt className="font-mono text-sm">{example}</dt>
            <dd className="text-xs text-muted-foreground">{meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

export function CategoryKeywords({ categoryId }: { categoryId: ID; onOpenRules?: () => void }) {
  const [drafts, setDrafts] = useState<Record<string, FilterDraft & { dirty: boolean }>>({})
  const changed = Object.values(drafts).filter((d) => d.dirty)

  return (
    <div className="grid items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="flex min-w-0 flex-col gap-4">
        <CategoryWordLists categoryId={categoryId} onDraft={(key, d) => setDrafts((prev) => ({ ...prev, [key]: d }))} />
        <FilterDryRun
          categoryId={categoryId}
          drafts={changed.map(({ ruleId, type, values }) => ({ ruleId, type, values }))}
          dirty={changed.length > 0}
        />
      </div>
      <Section title="Проверка на примере" description="Локальная симуляция по правилам категории" className="2xl:sticky 2xl:top-16">
        <FilterTester fixedCategoryId={categoryId} />
      </Section>
    </div>
  )
}
