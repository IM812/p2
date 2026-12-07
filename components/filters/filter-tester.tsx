'use client'

import { useState } from 'react'
import { CheckCircle2Icon, FlaskConicalIcon, XCircleIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useCategoryOptions } from '@/lib/api/options'
import { useRules } from '@/lib/api/hooks'
import { evaluateFilters, type FilterEvaluation } from '@/lib/filter-engine'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'
import { RuleTypeTag } from './rules-table'

export function FilterResult({ result }: { result: FilterEvaluation }) {
  return (
    <div className="flex flex-col gap-3">
      <div
        className={cn(
          'flex items-start gap-2 rounded-md border p-3 text-sm',
          result.passed ? 'border-success/25 bg-success-soft text-success' : 'border-warning/30 bg-warning-soft text-warning',
        )}
        role="status"
      >
        {result.passed ? <CheckCircle2Icon aria-hidden className="mt-0.5 size-4 shrink-0" /> : <XCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />}
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{result.passed ? 'Сообщение прошло фильтр' : 'Сообщение отклонено'}</span>
          {result.reason && <span className="text-foreground/80">Причина: {result.reason}</span>}
        </div>
      </div>
      {result.evaluations.length > 0 && (
        <ul className="divide-y rounded-md border text-[13px]">
          {result.evaluations.map((e) => (
            <li key={e.rule.id} className="flex flex-col gap-1 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <RuleTypeTag type={e.rule.type} />
                <span className="font-medium">{e.rule.name}</span>
                <span className={cn('ml-auto text-xs', e.satisfied ? 'text-success' : 'text-destructive')}>
                  {e.satisfied ? 'условие выполнено' : 'условие не выполнено'}
                </span>
              </div>
              <span className="font-mono text-xs text-muted-foreground">
                {e.matchedValues.length ? `Сработало: ${e.matchedValues.join(', ')}` : 'Совпадений нет'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function FilterTester({ fixedCategoryId, initialCategoryId }: { fixedCategoryId?: ID; initialCategoryId?: ID }) {
  const categoryOptions = useCategoryOptions()
  const [categoryId, setCategoryId] = useState<ID | null>(fixedCategoryId ?? initialCategoryId ?? null)
  const [text, setText] = useState('')
  const [result, setResult] = useState<FilterEvaluation | null>(null)
  const effective = fixedCategoryId ?? categoryId ?? categoryOptions[0]?.value ?? null
  const { data: rules } = useRules({ categoryId: effective ?? undefined })

  function run(e: React.FormEvent) {
    e.preventDefault()
    if (!effective || !rules) return
    setResult(evaluateFilters(text, rules, { categoryId: effective, chatId: null }))
  }

  return (
    <form onSubmit={run} className="flex flex-col gap-4 p-4">
      <FieldGroup>
        {!fixedCategoryId && (
          <Field>
            <FieldLabel htmlFor="tester-category">Категория</FieldLabel>
            <Select items={categoryOptions} value={effective} onValueChange={(v) => { setCategoryId(v as string); setResult(null) }}>
              <SelectTrigger id="tester-category" className="w-full">
                <SelectValue placeholder="Выберите категорию" />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {categoryOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="tester-text">Текст сообщения</FieldLabel>
          <Textarea id="tester-text" rows={5} value={text} onChange={(e) => { setText(e.target.value); setResult(null) }} placeholder="Вставьте пример сообщения из чата" />
          <FieldDescription>
            Проверка выполняется в браузере тем же модулем фильтрации (lib/filter-engine.ts), который использует Worker, по сохранённым правилам категории. Правила, привязанные к отдельному чату, здесь не применяются; лимиты и дедупликация проверяются только на сервере.
          </FieldDescription>
        </Field>
      </FieldGroup>
      <Button type="submit" variant="outline" className="self-start" disabled={!text.trim() || !rules}>
        <FlaskConicalIcon data-icon="inline-start" />
        Проверить
      </Button>
      {result && <FilterResult result={result} />}
    </form>
  )
}
