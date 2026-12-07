'use client'

import { useState } from 'react'
import { SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { AccountPicker } from '@/components/catalog/account-picker'
import { ModelPicker } from '@/components/shared/model-picker'
import { PlainSelect } from '@/components/shared/plain-select'
import { api, errorMessage, revalidate, useCategories } from '@/lib/api/hooks'
import type { ProvocationScenario, ProvocationScenarioInput } from '@/lib/api/engagement'
import { ServiceError } from '@/lib/api/service'

const EMPTY: ProvocationScenarioInput = {
  name: '',
  categoryId: null,
  brief: '',
  askerAccountIds: [],
  answererAccountIds: [],
  answerDelayMin: 3,
  answerDelayMax: 15,
  chatCooldownDays: 14,
  dailyLimit: 20,
  model: '',
  enabled: true,
}

const NONE = '__none'

export function ScenarioDialog({ scenario, open, onOpenChange }: { scenario: ProvocationScenario | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data: categories } = useCategories()
  const [draft, setDraft] = useState<ProvocationScenarioInput>(() => (scenario ? { ...EMPTY, ...scenario } : EMPTY))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [preview, setPreview] = useState<{ question: string; answer: string } | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const set = <K extends keyof ProvocationScenarioInput>(k: K, v: ProvocationScenarioInput[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors((e) => ({ ...e, [k]: '' }))
  }
  const categoryItems = [{ value: NONE, label: 'Без категории' }, ...(categories ?? []).map((c) => ({ value: c.id, label: c.name }))]

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      await api.saveProvocationScenario(scenario?.id ?? null, draft)
      await revalidate('provocation-scenarios')
      toast.success(scenario ? 'Сценарий сохранён' : 'Сценарий создан', { description: scenario ? undefined : 'Теперь выберите чаты, в которых он запустится.' })
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  async function runPreview() {
    if (!scenario) return
    setPreviewing(true)
    try {
      setPreview(await api.previewProvocation(scenario.id, { chatTitle: 'Чат жителей ЖК' }))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPreviewing(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{scenario ? 'Сценарий провокатора' : 'Новый сценарий'}</DialogTitle>
            <DialogDescription>Провокатор задаёт в чате вопрос, через несколько минут отвечающий советует то, что нужно продвинуть. Тексты пишет AI под каждый чат.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.name || undefined}>
                <FieldLabel htmlFor="sc-name">Название</FieldLabel>
                <Input id="sc-name" value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="Ремонт · ЖК Новый город" aria-invalid={!!errors.name || undefined} />
                {errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
              <Field>
                <FieldLabel htmlFor="sc-cat">Категория</FieldLabel>
                <PlainSelect id="sc-cat" items={categoryItems} value={draft.categoryId ?? NONE} onChange={(v) => set('categoryId', v === NONE ? null : v)} className="w-full" />
                <FieldDescription>Даёт тему и расписание работы.</FieldDescription>
              </Field>
            </div>
            <Field data-invalid={!!errors.brief || undefined}>
              <FieldLabel htmlFor="sc-brief">Ситуация и рекомендация</FieldLabel>
              <Textarea
                id="sc-brief"
                rows={5}
                value={draft.brief}
                onChange={(e) => set('brief', e.target.value)}
                placeholder="Житель ищет, кто сделает ремонт ванной под ключ и не затянет сроки. Отвечающий советует бригаду «Мастер Плюс» (@master_plus), делали у него в прошлом месяце: приехали на замер на следующий день."
                aria-invalid={!!errors.brief || undefined}
              />
              {errors.brief ? <FieldError>{errors.brief}</FieldError> : <FieldDescription>Контакт для рекомендации укажите здесь же — AI вставит его в ответ.</FieldDescription>}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.askerAccountIds || undefined}>
                <FieldLabel>Провокаторы · задают вопрос</FieldLabel>
                <div className="max-h-56 overflow-y-auto rounded-md border p-2">
                  <AccountPicker value={draft.askerAccountIds} onChange={(v) => set('askerAccountIds', v)} />
                </div>
                {errors.askerAccountIds && <FieldError>{errors.askerAccountIds}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.answererAccountIds || undefined}>
                <FieldLabel>Отвечающие · дают рекомендацию</FieldLabel>
                <div className="max-h-56 overflow-y-auto rounded-md border p-2">
                  <AccountPicker value={draft.answererAccountIds} onChange={(v) => set('answererAccountIds', v)} />
                </div>
                {errors.answererAccountIds ? <FieldError>{errors.answererAccountIds}</FieldError> : <FieldDescription>Всегда другой аккаунт, чем провокатор.</FieldDescription>}
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-4">
              <Field data-invalid={!!errors.answerDelayMin || undefined}>
                <FieldLabel htmlFor="sc-dmin">Ответ через, мин от</FieldLabel>
                <Input id="sc-dmin" type="number" min={1} max={1440} value={draft.answerDelayMin} onChange={(e) => set('answerDelayMin', Number(e.target.value))} />
              </Field>
              <Field data-invalid={!!errors.answerDelayMax || undefined}>
                <FieldLabel htmlFor="sc-dmax">до</FieldLabel>
                <Input id="sc-dmax" type="number" min={1} max={1440} value={draft.answerDelayMax} onChange={(e) => set('answerDelayMax', Number(e.target.value))} />
              </Field>
              <Field>
                <FieldLabel htmlFor="sc-cool">Пауза в чате, дн</FieldLabel>
                <Input id="sc-cool" type="number" min={0} max={365} value={draft.chatCooldownDays} onChange={(e) => set('chatCooldownDays', Number(e.target.value))} />
              </Field>
              <Field>
                <FieldLabel htmlFor="sc-daily">Вопросов в сутки</FieldLabel>
                <Input id="sc-daily" type="number" min={0} max={1000} value={draft.dailyLimit} onChange={(e) => set('dailyLimit', Number(e.target.value))} />
              </Field>
            </div>
            {(errors.answerDelayMin || errors.answerDelayMax) && <FieldError>{errors.answerDelayMin || errors.answerDelayMax}</FieldError>}
            <Field data-invalid={!!errors.model || undefined}>
              <FieldLabel htmlFor="sc-model">Модель</FieldLabel>
              <ModelPicker id="sc-model" value={draft.model} onChange={(v) => set('model', v)} invalid={!!errors.model} />
              {errors.model ? <FieldError>{errors.model}</FieldError> : <FieldDescription>Пусто — модель по умолчанию из настроек.</FieldDescription>}
            </Field>
            <Field orientation="horizontal">
              <Switch id="sc-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
              <FieldLabel htmlFor="sc-enabled">Сценарий активен</FieldLabel>
            </Field>
          </FieldGroup>

          {scenario && (
            <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">Пример сценки</span>
                <Button type="button" variant="outline" size="sm" onClick={runPreview} disabled={previewing}>
                  {previewing ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
                  Сгенерировать
                </Button>
              </div>
              {preview ? (
                <div className="flex flex-col gap-2 text-sm">
                  <p>
                    <span className="text-muted-foreground">Провокатор: </span>
                    {preview.question}
                  </p>
                  <p>
                    <span className="text-muted-foreground">Отвечающий: </span>
                    {preview.answer}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Пример по сохранённому описанию — без отправки в Telegram.</p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              {scenario ? 'Сохранить' : 'Создать сценарий'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
