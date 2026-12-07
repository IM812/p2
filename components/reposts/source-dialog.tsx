'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { DEFAULT_REPOST_CHANNEL_TITLE, type RepostSource, type RepostSourceInput } from '@/lib/api/repost'
import { ServiceError } from '@/lib/api/service'

export function SourceDialog({ source, open, onOpenChange }: { source: RepostSource | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [draft, setDraft] = useState<RepostSourceInput>(() =>
    source
      ? {
          link: `https://t.me/${source.username}`,
          enabled: source.enabled,
          dropAuthor: source.dropAuthor,
          spreadMinutes: source.spreadMinutes,
          channelTitle: source.channelTitle,
          backfill: source.backfill,
        }
      : { link: '', enabled: true, dropAuthor: false, spreadMinutes: 30, channelTitle: DEFAULT_REPOST_CHANNEL_TITLE, backfill: 3 },
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const set = <K extends keyof RepostSourceInput>(k: K, v: RepostSourceInput[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors({})
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      await api.saveRepostSource(source?.id ?? null, draft)
      await revalidate('repost-sources')
      toast.success(source ? 'Настройки сохранены' : 'Источник добавлен', { description: source ? undefined : 'Теперь добавьте аккаунты, которые будут репостить его к себе.' })
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <DialogHeader>
            <DialogTitle>{source ? 'Настройки источника' : 'Новый источник'}</DialogTitle>
            <DialogDescription>Новые посты публичного канала-источника пересылаются в собственные каналы выбранных аккаунтов, каждый в своё случайное время.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!errors.link || undefined}>
              <FieldLabel htmlFor="rs-link">Канал-источник</FieldLabel>
              <Input
                id="rs-link"
                value={draft.link}
                onChange={(e) => set('link', e.target.value)}
                placeholder="https://t.me/fondvo"
                aria-invalid={!!errors.link || undefined}
                autoFocus={!source}
              />
              {errors.link ? <FieldError>{errors.link}</FieldError> : <FieldDescription>Публичный канал: @username или https://t.me/username</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="rs-title">Название своего канала у аккаунтов</FieldLabel>
              <Input id="rs-title" value={draft.channelTitle} onChange={(e) => set('channelTitle', e.target.value)} />
              <FieldDescription>По нему воркер находит канал аккаунта. С этим же названием создаётся канал, если его нет.</FieldDescription>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.spreadMinutes || undefined}>
                <FieldLabel htmlFor="rs-spread">Разброс по времени, мин</FieldLabel>
                <Input
                  id="rs-spread"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={720}
                  value={draft.spreadMinutes}
                  onChange={(e) => set('spreadMinutes', Number(e.target.value))}
                  aria-invalid={!!errors.spreadMinutes || undefined}
                />
                {errors.spreadMinutes ? <FieldError>{errors.spreadMinutes}</FieldError> : <FieldDescription>Аккаунты не репостят все в одну секунду.</FieldDescription>}
              </Field>
              <Field data-invalid={!!errors.backfill || undefined}>
                <FieldLabel htmlFor="rs-backfill">Последних постов при старте</FieldLabel>
                <Input
                  id="rs-backfill"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={20}
                  value={draft.backfill}
                  onChange={(e) => set('backfill', Number(e.target.value))}
                  aria-invalid={!!errors.backfill || undefined}
                />
                {errors.backfill ? <FieldError>{errors.backfill}</FieldError> : <FieldDescription>Только при первой проверке, дальше идут только новые.</FieldDescription>}
              </Field>
            </div>
            <Field orientation="horizontal">
              <Switch id="rs-drop" checked={draft.dropAuthor} onCheckedChange={(v) => set('dropAuthor', !!v)} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="rs-drop">Копировать без пометки «Переслано из»</FieldLabel>
                <FieldDescription>Выключено — у поста видна ссылка на канал-источник.</FieldDescription>
              </div>
            </Field>
            <Field orientation="horizontal">
              <Switch id="rs-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
              <FieldLabel htmlFor="rs-enabled">Автопостинг включён</FieldLabel>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              {source ? 'Сохранить' : 'Добавить источник'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
