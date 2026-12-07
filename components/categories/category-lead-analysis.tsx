'use client'

import { useState } from 'react'
import Link from 'next/link'
import { DatabaseIcon, RefreshCwIcon, SparklesIcon, UsersRoundIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ErrorState } from '@/components/shared/data-states'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useCategoryGrowth, useLeadBases, useLeadStats } from '@/lib/api/hooks'
import type { CategoryGrowth } from '@/lib/api/growth'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'
import { NumberField, SaveBar, SectionTitle } from './growth-save-bar'

type Draft = Pick<CategoryGrowth, 'leadAnalysis' | 'baseCheck'>

export function CategoryLeadAnalysisTab({ category }: { category: CategoryView }) {
  const { data, error, mutate } = useCategoryGrowth(category.id)
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return <LeadAnalysisForm key={JSON.stringify([data.leadAnalysis, data.baseCheck])} categoryId={category.id} saved={{ leadAnalysis: data.leadAnalysis, baseCheck: data.baseCheck }} />
}

function LeadAnalysisForm({ categoryId, saved }: { categoryId: string; saved: Draft }) {
  const [draft, setDraft] = useState<Draft>(saved)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [reanalyzing, setReanalyzing] = useState(false)
  const { data: bases } = useLeadBases()
  const { data: stats } = useLeadStats(categoryId)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const la = draft.leadAnalysis
  const bc = draft.baseCheck

  const setLa = (patch: Partial<Draft['leadAnalysis']>) => setDraft((d) => ({ ...d, leadAnalysis: { ...d.leadAnalysis, ...patch } }))
  const setBc = (patch: Partial<Draft['baseCheck']>) => {
    setDraft((d) => ({ ...d, baseCheck: { ...d.baseCheck, ...patch } }))
    setErrors((e) => ({ ...e, baseIds: '' }))
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (bc.enabled && !bc.baseIds.length) return setErrors({ baseIds: 'Выберите хотя бы одну базу' })
    setSaving(true)
    try {
      await api.updateCategoryGrowth(categoryId, draft)
      await revalidate('category-growth', 'lead-stats')
      toast.success('Сортировка лидов сохранена', { description: 'Новые заявки будут проверяться по этим правилам.' })
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function reanalyze() {
    setReanalyzing(true)
    try {
      const r = await api.reanalyzeLeads(categoryId, 3)
      await revalidate('lead-stats', 'sorted-leads')
      toast.success(`В очереди на анализ: ${formatNumber(r.queued)}`, { description: 'Заявки за 3 дня проверятся в ближайших циклах обработки.' })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setReanalyzing(false)
    }
  }

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <SaveBar dirty={dirty} saving={saving} onReset={() => (setDraft(saved), setErrors({}))} />

      {stats && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border px-4 py-3 text-sm">
          <span className="text-muted-foreground">За 30 дней:</span>
          <Stat label="хотят купить" value={stats.buy} />
          <Stat label="просят звонок" value={stats.call} />
          <Stat label="неактуально" value={stats.irrelevant} />
          <Stat label="найдены в базе" value={stats.base} />
          <Stat label="пар" value={stats.pairs} />
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={reanalyze} disabled={reanalyzing}>
              {reanalyzing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
              Перепроверить за 3 дня
            </Button>
            <Button type="button" variant="ghost" size="sm" render={<Link href={`/lead-sorting?category=${categoryId}`} />} nativeButton={false}>
              Открыть сортировку
            </Button>
          </div>
        </div>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title={<SectionTitle icon={SparklesIcon}>AI-сортировка заявок</SectionTitle>} description="Каждая новая заявка получает метки: купить, звонок, неактуально, релевантность">
          <FieldGroup className="p-4">
            <Field orientation="horizontal">
              <Switch id="la-enabled" checked={la.enabled} onCheckedChange={(v) => setLa({ enabled: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="la-enabled">Анализировать новые заявки</FieldLabel>
                <FieldDescription>Один короткий запрос к нейросети на заявку. Результат — метки на странице «Сортировка лидов».</FieldDescription>
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="la-buy">Промпт «Хочет купить»</FieldLabel>
              <Textarea id="la-buy" rows={2} value={la.buyPrompt} onChange={(e) => setLa({ buyPrompt: e.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="la-call">Промпт «Звонок»</FieldLabel>
              <Textarea id="la-call" rows={2} value={la.callPrompt} onChange={(e) => setLa({ callPrompt: e.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="la-irr">Промпт «Неактуально»</FieldLabel>
              <Textarea id="la-irr" rows={2} value={la.irrelevantPrompt} onChange={(e) => setLa({ irrelevantPrompt: e.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="la-rel">Проверка отношения к вопросу</FieldLabel>
              <Textarea id="la-rel" rows={2} value={la.relevancePrompt} onChange={(e) => setLa({ relevancePrompt: e.target.value })} />
              <FieldDescription>Нейросеть ставит оценку 0–100. Описание категории тоже передаётся в запрос.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="la-min">Минимальная релевантность</FieldLabel>
              <NumberField id="la-min" value={la.minRelevance} onChange={(v) => setLa({ minRelevance: Math.min(100, v) })} />
              <FieldDescription>Ниже порога заявка помечается «Неактуально». 0 — не учитывать.</FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <Switch id="la-dismiss" checked={la.autoDismissIrrelevant} onCheckedChange={(v) => setLa({ autoDismissIrrelevant: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="la-dismiss">Закрывать неактуальные</FieldLabel>
                <FieldDescription>Статус заявки — «Отклонена», ответ сендера или чаттера отменяется, если ещё не ушёл.</FieldDescription>
              </div>
            </Field>
            <Field data-invalid={!!errors.leadModel || undefined}>
              <FieldLabel htmlFor="la-model">Модель</FieldLabel>
              <ModelPicker id="la-model" value={la.model} onChange={(v) => setLa({ model: v })} invalid={!!errors.leadModel} />
              {errors.leadModel ? <FieldError>{errors.leadModel}</FieldError> : <FieldDescription>Пусто — модель по умолчанию. Хватит быстрой и дешёвой.</FieldDescription>}
            </Field>
          </FieldGroup>
        </Section>

        <div className="flex flex-col gap-4">
          <Section title={<SectionTitle icon={UsersRoundIcon}>Продавцы и покупатели</SectionTitle>} description="Находит пары: один ищет то, что другой предлагает">
            <FieldGroup className="p-4">
              <Field orientation="horizontal">
                <Switch id="la-sides" checked={la.sidesEnabled} onCheckedChange={(v) => setLa({ sidesEnabled: !!v, matchPairs: v ? la.matchPairs : false })} />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="la-sides">Определять сторону автора</FieldLabel>
                  <FieldDescription>Покупатель, продавец или непонятно.</FieldDescription>
                </div>
              </Field>
              {la.sidesEnabled && (
                <>
                  <Field>
                    <FieldLabel htmlFor="la-sides-prompt">Промпт стороны</FieldLabel>
                    <Textarea id="la-sides-prompt" rows={3} value={la.sidesPrompt} onChange={(e) => setLa({ sidesPrompt: e.target.value })} />
                  </Field>
                  <Field orientation="horizontal">
                    <Switch id="la-pairs" checked={la.matchPairs} onCheckedChange={(v) => setLa({ matchPairs: !!v })} />
                    <div className="flex flex-col gap-0.5">
                      <FieldLabel htmlFor="la-pairs">Искать пары продавец/покупатель</FieldLabel>
                      <FieldDescription>Сравниваем суть запросов за 14 дней. Пары — на странице «Сортировка лидов».</FieldDescription>
                    </div>
                  </Field>
                  {la.matchPairs && (
                    <Field>
                      <FieldLabel htmlFor="la-score">Минимальное сходство, %</FieldLabel>
                      <NumberField id="la-score" value={la.pairMinScore} onChange={(v) => setLa({ pairMinScore: Math.min(100, v) })} />
                      <FieldDescription>Чем выше — тем меньше, но точнее пары. 30–50 — хорошее начало.</FieldDescription>
                    </Field>
                  )}
                </>
              )}
            </FieldGroup>
          </Section>

          <Section title={<SectionTitle icon={DatabaseIcon}>Проверка по базе</SectionTitle>} description="Автор уже есть в вашей базе клиентов или в чёрном списке">
            <FieldGroup className="p-4">
              <Field orientation="horizontal">
                <Switch id="bc-enabled" checked={bc.enabled} onCheckedChange={(v) => setBc({ enabled: !!v })} />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="bc-enabled">Проверять автора по базам</FieldLabel>
                  <FieldDescription>Сверяем @username, Telegram ID и номера телефонов из текста сообщения.</FieldDescription>
                </div>
              </Field>
              {bc.enabled && (
                <>
                  <FieldSet data-invalid={!!errors.baseIds || undefined}>
                    <FieldLegend variant="label">Базы</FieldLegend>
                    {!bases ? (
                      <Skeleton className="h-16 w-full" />
                    ) : !bases.length ? (
                      <p className="text-sm text-muted-foreground">
                        Баз пока нет.{' '}
                        <Link href="/bases" className="font-medium text-primary underline-offset-4 hover:underline">
                          Создайте базу
                        </Link>{' '}
                        и загрузите номера или юзернеймы.
                      </p>
                    ) : (
                      <ul className="flex flex-col gap-2">
                        {bases.map((b) => {
                          const checked = bc.baseIds.includes(b.id)
                          return (
                            <li key={b.id}>
                              <label className="flex items-center gap-2 text-sm">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(v) => setBc({ baseIds: v ? [...bc.baseIds, b.id] : bc.baseIds.filter((x) => x !== b.id) })}
                                />
                                <span className="font-medium">{b.name}</span>
                                <span className="text-xs text-muted-foreground tabular-nums">{formatNumber(b.counts.username + b.counts.phone + b.counts.user_id)} записей</span>
                              </label>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                    {errors.baseIds && <FieldError>{errors.baseIds}</FieldError>}
                  </FieldSet>
                  <FieldSet>
                    <FieldLegend variant="label">Автор найден в базе</FieldLegend>
                    <ToggleGroup variant="outline" value={[bc.action]} onValueChange={(v) => v[0] && setBc({ action: v[0] as 'mark' | 'dismiss' })} className="w-full">
                      <ToggleGroupItem value="mark" className="flex-1">
                        Пометить
                      </ToggleGroupItem>
                      <ToggleGroupItem value="dismiss" className="flex-1">
                        Закрыть заявку
                      </ToggleGroupItem>
                    </ToggleGroup>
                    <FieldDescription>
                      {bc.action === 'mark' ? 'Заявка работает как обычно, но с меткой базы.' : 'Заявка отклоняется, ответ автору отменяется — например, для действующих клиентов или чёрного списка.'}
                    </FieldDescription>
                  </FieldSet>
                </>
              )}
            </FieldGroup>
          </Section>
        </div>
      </div>
    </form>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="font-semibold tabular-nums">{formatNumber(value)}</span>
      <span className="text-muted-foreground">{label}</span>
    </span>
  )
}
