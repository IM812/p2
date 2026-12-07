'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { TokenEditor } from '@/components/shared/token-editor'
import { api, revalidate, useChats } from '@/lib/api/hooks'
import { useCategoryOptions } from '@/lib/api/options'
import { ServiceError, type RuleInput } from '@/lib/api/service'
import { matchModeLabel, ruleTypeMeta } from '@/lib/labels'
import type { FilterMatchMode, FilterRule, FilterRuleType } from '@/lib/types'

type Errors = Partial<Record<'name' | 'values' | 'categoryId' | 'priority', string>>

const ALL_CHATS = '__all'

export function RuleDialog({
  open,
  onOpenChange,
  rule,
  defaults,
  lockCategory,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  rule?: FilterRule | null
  defaults?: Partial<RuleInput>
  lockCategory?: boolean
}) {
  const initial: RuleInput = rule
    ? { name: rule.name, categoryId: rule.categoryId, chatId: rule.chatId, type: rule.type, matchMode: rule.matchMode, values: rule.values, priority: rule.priority, active: rule.active }
    : { name: '', categoryId: '', chatId: null, type: 'include_any', matchMode: 'substring', values: [], priority: 50, active: true, ...defaults }
  const [form, setForm] = useState<RuleInput>(initial)
  const [errors, setErrors] = useState<Errors>({})
  const [pending, setPending] = useState(false)
  const categoryOptions = useCategoryOptions()
  const { data: chats } = useChats(form.categoryId ? { categoryId: form.categoryId, pageSize: 100, sort: 'title', dir: 'asc' } : null)
  const set = <K extends keyof RuleInput>(k: K, v: RuleInput[K]) => setForm((f) => ({ ...f, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const errs: Errors = {}
    if (!form.name.trim()) errs.name = 'Укажите название правила'
    if (!form.categoryId) errs.categoryId = 'Выберите категорию'
    if (form.values.length === 0) errs.values = 'Добавьте хотя бы одно значение'
    if (!Number.isInteger(form.priority) || form.priority < 0 || form.priority > 999) errs.priority = 'Целое число от 0 до 999'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setPending(true)
    try {
      if (rule) await api.updateRule(rule.id, form)
      else await api.createRule(form)
      await revalidate('rules', 'categories', 'category', 'category-changes')
      toast.success(rule ? 'Правило сохранено' : 'Правило создано')
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(err instanceof Error ? err.message : 'Не удалось сохранить правило')
    } finally {
      setPending(false)
    }
  }

  const chatItems = [{ value: ALL_CHATS, label: 'Все чаты категории' }, ...(chats?.items ?? []).map((c) => ({ value: c.id, label: c.title }))]

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{rule ? 'Редактирование правила' : 'Новое правило фильтрации'}</DialogTitle>
          <DialogDescription>Правила проверяются до отправки сообщения на AI-проверку. Сначала стоп-слова, затем обязательные и ключевые слова.</DialogDescription>
        </DialogHeader>
        <form id="rule-form" onSubmit={submit}>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.name || undefined}>
                <FieldLabel htmlFor="rule-name">Название</FieldLabel>
                <Input id="rule-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Например, Стоп-слова: вакансии" aria-invalid={!!errors.name || undefined} />
                {errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.categoryId || undefined}>
                <FieldLabel htmlFor="rule-category">Категория</FieldLabel>
                <Select items={categoryOptions} value={form.categoryId || null} onValueChange={(v) => setForm((f) => ({ ...f, categoryId: String(v ?? ''), chatId: null }))} disabled={lockCategory}>
                  <SelectTrigger id="rule-category" className="w-full" aria-invalid={!!errors.categoryId || undefined}>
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
                {errors.categoryId && <FieldError>{errors.categoryId}</FieldError>}
              </Field>
            </div>

            <Field>
              <FieldLabel>Тип условия</FieldLabel>
              <ToggleGroup value={[form.type]} onValueChange={(v) => v[0] && set('type', v[0] as FilterRuleType)} variant="outline" size="sm" spacing={0} className="flex-wrap">
                {(Object.keys(ruleTypeMeta) as FilterRuleType[]).map((t) => (
                  <ToggleGroupItem key={t} value={t} className="px-3 text-xs">{ruleTypeMeta[t].label}</ToggleGroupItem>
                ))}
              </ToggleGroup>
              <FieldDescription>{ruleTypeMeta[form.type].hint}</FieldDescription>
            </Field>

            <Field data-invalid={!!errors.values || undefined}>
              <FieldLabel htmlFor="rule-values">Значения</FieldLabel>
              <TokenEditor id="rule-values" values={form.values} onChange={(v) => set('values', v)} invalid={!!errors.values} tone={form.type === 'exclude_any' ? 'exclude' : 'default'} placeholder="Слово или фраза, Enter — добавить" />
              {errors.values ? <FieldError>{errors.values}</FieldError> : <FieldDescription>Регистр и «ё/е» не учитываются. Связка «помоч + бойц|фронт» сработает, только если в сообщении есть обе части; «|» — любой из вариантов.</FieldDescription>}
            </Field>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel>Сравнение</FieldLabel>
                <ToggleGroup value={[form.matchMode]} onValueChange={(v) => v[0] && set('matchMode', v[0] as FilterMatchMode)} variant="outline" size="sm" spacing={0}>
                  {(Object.keys(matchModeLabel) as FilterMatchMode[]).map((m) => (
                    <ToggleGroupItem key={m} value={m} className="px-2.5 text-xs">{matchModeLabel[m]}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </Field>
              <Field data-invalid={!!errors.priority || undefined}>
                <FieldLabel htmlFor="rule-priority">Приоритет</FieldLabel>
                <Input id="rule-priority" type="number" min={0} max={999} value={form.priority} onChange={(e) => set('priority', Number(e.target.value))} aria-invalid={!!errors.priority || undefined} className="w-28" />
                {errors.priority ? <FieldError>{errors.priority}</FieldError> : <FieldDescription>Меньше — раньше.</FieldDescription>}
              </Field>
              <Field>
                <FieldLabel htmlFor="rule-chat">Область действия</FieldLabel>
                <Select items={chatItems} value={form.chatId ?? ALL_CHATS} onValueChange={(v) => set('chatId', !v || v === ALL_CHATS ? null : String(v))} disabled={!form.categoryId}>
                  <SelectTrigger id="rule-chat" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      {chatItems.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field orientation="horizontal">
              <Switch id="rule-active" checked={form.active} onCheckedChange={(v) => set('active', v)} />
              <FieldContent>
                <FieldLabel htmlFor="rule-active">Правило активно</FieldLabel>
                <FieldDescription>Неактивные правила сохраняются, но не участвуют в проверке.</FieldDescription>
              </FieldContent>
            </Field>
          </FieldGroup>
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>Отмена</Button>
          <Button type="submit" form="rule-form" disabled={pending}>
            {pending && <Spinner data-icon="inline-start" />}
            {rule ? 'Сохранить' : 'Создать правило'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
