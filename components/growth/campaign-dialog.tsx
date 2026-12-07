'use client'

import { useState } from 'react'
import { SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AccountPicker } from '@/components/catalog/account-picker'
import { ModelPicker } from '@/components/shared/model-picker'
import { PlainSelect } from '@/components/shared/plain-select'
import { NumberField } from '@/components/categories/growth-save-bar'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { BaseCampaign, BaseCampaignInput, LeadBase } from '@/lib/api/growth'
import { ServiceError } from '@/lib/api/service'

const EMPTY: BaseCampaignInput = {
  name: '',
  baseId: '',
  mode: 'message',
  accountIds: [],
  template: 'Здравствуйте, {first_name}! ',
  prompt: '',
  model: '',
  target: '',
  dailyLimitPerAccount: 20,
  delayMinSeconds: 90,
  delayMaxSeconds: 240,
  enabled: false,
}

export function CampaignDialog({
  campaign,
  bases,
  open,
  onOpenChange,
}: {
  campaign: BaseCampaign | null
  bases: LeadBase[]
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [draft, setDraft] = useState<BaseCampaignInput>(() => (campaign ? { ...EMPTY, ...campaign } : { ...EMPTY, baseId: bases[0]?.id ?? '' }))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const set = <K extends keyof BaseCampaignInput>(k: K, v: BaseCampaignInput[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors((e) => ({ ...e, [k]: '' }))
  }
  const useAi = draft.prompt.trim().length > 0

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      await api.saveBaseCampaign(campaign?.id ?? null, draft)
      await revalidate('base-campaigns', 'campaign-targets')
      toast.success(campaign ? 'Рассылка сохранена' : 'Рассылка создана', { description: draft.enabled ? 'Первое сообщение уйдёт в ближайшем цикле.' : 'Включите её, когда будете готовы.' })
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  async function runPreview() {
    setPreviewing(true)
    try {
      setPreview((await api.previewBaseMessage({ template: draft.template, prompt: draft.prompt, model: draft.model, sample: 'Анна Петрова' })).text)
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
            <DialogTitle>{campaign ? 'Рассылка по базе' : 'Новая рассылка по базе'}</DialogTitle>
            <DialogDescription>Аккаунты по очереди пишут или приглашают контакты из базы — с паузами и дневным лимитом.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.name || undefined}>
                <FieldLabel htmlFor="bc-name">Название</FieldLabel>
                <Input id="bc-name" value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="Старые клиенты · весна" aria-invalid={!!errors.name || undefined} />
                {errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.baseId || undefined}>
                <FieldLabel htmlFor="bc-base">База</FieldLabel>
                <PlainSelect id="bc-base" items={bases.map((b) => ({ value: b.id, label: b.name }))} value={draft.baseId} onChange={(v) => set('baseId', v)} className="w-full" />
                {errors.baseId && <FieldError>{errors.baseId}</FieldError>}
              </Field>
            </div>
            <FieldSet>
              <FieldLegend variant="label">Что делать</FieldLegend>
              <ToggleGroup variant="outline" value={[draft.mode]} onValueChange={(v) => v[0] && set('mode', v[0] as 'message' | 'invite')} className="w-full">
                <ToggleGroupItem value="message" className="flex-1">
                  Написать сообщение
                </ToggleGroupItem>
                <ToggleGroupItem value="invite" className="flex-1">
                  Пригласить в чат
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>Номера телефонов временно добавляются в контакты аккаунта, чтобы найти пользователя, и удаляются после действия.</FieldDescription>
            </FieldSet>
            <Field data-invalid={!!errors.target || undefined}>
              <FieldLabel htmlFor="bc-target">{draft.mode === 'invite' ? 'Куда приглашать' : 'Ссылка для {link} (необязательно)'}</FieldLabel>
              <Input id="bc-target" value={draft.target} onChange={(e) => set('target', e.target.value)} placeholder="@my_channel или https://t.me/+AbCdEf" aria-invalid={!!errors.target || undefined} />
              {errors.target && <FieldError>{errors.target}</FieldError>}
            </Field>
            {draft.mode === 'message' && (
              <>
                <Field data-invalid={!!errors.template || undefined}>
                  <FieldLabel htmlFor="bc-template">{useAi ? 'Ориентир для AI' : 'Шаблон сообщения'}</FieldLabel>
                  <Textarea id="bc-template" rows={3} value={draft.template} onChange={(e) => set('template', e.target.value)} aria-invalid={!!errors.template || undefined} />
                  {errors.template ? <FieldError>{errors.template}</FieldError> : <FieldDescription>{'{first_name}'}, {'{name}'}, {'{username}'}, {'{link}'} подставятся.</FieldDescription>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="bc-prompt">Отдельный промпт для рассылки (AI)</FieldLabel>
                  <Textarea
                    id="bc-prompt"
                    rows={3}
                    value={draft.prompt}
                    onChange={(e) => set('prompt', e.target.value)}
                    placeholder="Ты менеджер мебельной фабрики. Напиши бывшему клиенту короткое тёплое сообщение о весенней скидке 15 %, без давления."
                  />
                  <FieldDescription>Заполнен — каждое сообщение пишет нейросеть, тексты не повторяются. Пусто — отправляется шаблон.</FieldDescription>
                </Field>
                {useAi && (
                  <Field data-invalid={!!errors.model || undefined}>
                    <FieldLabel htmlFor="bc-model">Модель</FieldLabel>
                    <ModelPicker id="bc-model" value={draft.model} onChange={(v) => set('model', v)} invalid={!!errors.model} />
                    {errors.model && <FieldError>{errors.model}</FieldError>}
                  </Field>
                )}
                <div className="flex flex-col gap-2">
                  <Button type="button" variant="outline" size="sm" className="self-start" onClick={runPreview} disabled={previewing}>
                    {previewing ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
                    Пример сообщения
                  </Button>
                  {preview && <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm whitespace-pre-line">{preview}</p>}
                </div>
              </>
            )}
            <Field data-invalid={!!errors.accountIds || undefined}>
              <FieldLabel>Аккаунты</FieldLabel>
              <div className="max-h-64 overflow-y-auto rounded-md border">
                <AccountPicker value={draft.accountIds} onChange={(v) => set('accountIds', v)} />
              </div>
              {errors.accountIds && <FieldError>{errors.accountIds}</FieldError>}
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field data-invalid={!!errors.dailyLimitPerAccount || undefined}>
                <FieldLabel htmlFor="bc-limit">В сутки на аккаунт</FieldLabel>
                <NumberField id="bc-limit" value={draft.dailyLimitPerAccount} onChange={(v) => set('dailyLimitPerAccount', v)} invalid={!!errors.dailyLimitPerAccount} />
                {errors.dailyLimitPerAccount && <FieldError>{errors.dailyLimitPerAccount}</FieldError>}
              </Field>
              <Field data-invalid={!!errors.delayMinSeconds || undefined}>
                <FieldLabel htmlFor="bc-dmin">Пауза от, с</FieldLabel>
                <NumberField id="bc-dmin" value={draft.delayMinSeconds} onChange={(v) => set('delayMinSeconds', v)} invalid={!!errors.delayMinSeconds} />
                {errors.delayMinSeconds && <FieldError>{errors.delayMinSeconds}</FieldError>}
              </Field>
              <Field>
                <FieldLabel htmlFor="bc-dmax">Пауза до, с</FieldLabel>
                <NumberField id="bc-dmax" value={draft.delayMaxSeconds} onChange={(v) => set('delayMaxSeconds', v)} />
              </Field>
            </div>
            <Field orientation="horizontal">
              <Switch id="bc-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
              <FieldLabel htmlFor="bc-enabled">Запустить сразу</FieldLabel>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
