'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ModelPicker } from '@/components/shared/model-picker'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { BOOST_EMOJIS, type BoostCampaign, type BoostCampaignInput, type BoostSettings, DEFAULT_BOOST_SETTINGS } from '@/lib/api/boost'
import { ServiceError } from '@/lib/api/service'
import { cn } from '@/lib/utils'
import { ACTION_META } from './labels'

type Level = 'view' | 'react' | 'comment'

function LevelBlock({ level, enabled, onToggle, children }: { level: Level; enabled: boolean; onToggle: (v: boolean) => void; children: React.ReactNode }) {
  const meta = ACTION_META[level]
  const Icon = meta.icon
  return (
    <div className={cn('flex flex-col gap-3 rounded-xl border p-3 transition-colors', enabled ? 'bg-card' : 'bg-muted/30')}>
      <div className="flex items-center gap-3">
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', meta.tone)}>
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">{meta.label}</span>
          <span className="text-xs text-muted-foreground">{meta.audience}</span>
        </div>
        <Switch checked={enabled} onCheckedChange={(v) => onToggle(!!v)} aria-label={`${meta.label}: ${enabled ? 'выключить' : 'включить'}`} />
      </div>
      {enabled && <div className="grid gap-3 sm:grid-cols-2">{children}</div>}
    </div>
  )
}

export function BoostCampaignDialog({ campaign, open, onOpenChange }: { campaign: BoostCampaign | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [draft, setDraft] = useState<BoostCampaignInput>(() =>
    campaign
      ? { name: campaign.name, channelLink: campaign.channelLink, enabled: campaign.enabled, settings: campaign.settings }
      : { name: '', channelLink: '', enabled: true, settings: DEFAULT_BOOST_SETTINGS },
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const s = draft.settings
  const patch = <K extends keyof BoostSettings>(k: K, v: Partial<BoostSettings[K]>) => {
    setDraft((d) => ({ ...d, settings: { ...d.settings, [k]: { ...d.settings[k], ...v } } }))
    setErrors({})
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      await api.saveBoostCampaign(campaign?.id ?? null, draft)
      await revalidate('boost-campaigns', 'boost-tasks')
      toast.success(campaign ? 'Настройки сохранены' : 'Канал добавлен', { description: campaign ? 'План на сегодня пересчитается в ближайшую минуту.' : 'Теперь подпишите на него аккаунты.' })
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
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <DialogHeader>
            <DialogTitle>{campaign ? 'Настройки раскачки' : 'Новый канал'}</DialogTitle>
            <DialogDescription>Сначала аккаунты подписываются, затем подписчики понемногу смотрят посты, ставят реакции и комментируют — каждый в случайное время.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.channelLink || undefined}>
                <FieldLabel htmlFor="bc-link">Канал</FieldLabel>
                <Input
                  id="bc-link"
                  value={draft.channelLink}
                  onChange={(e) => (setDraft((d) => ({ ...d, channelLink: e.target.value })), setErrors({}))}
                  placeholder="https://t.me/channel"
                  aria-invalid={!!errors.channelLink || undefined}
                  autoFocus={!campaign}
                />
                {errors.channelLink ? <FieldError>{errors.channelLink}</FieldError> : <FieldDescription>@username, t.me/… или приглашение t.me/+…</FieldDescription>}
              </Field>
              <Field>
                <FieldLabel htmlFor="bc-name">Название</FieldLabel>
                <Input id="bc-name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder="Как канал подписан в панели" />
                <FieldDescription>Пусто — возьмём из ссылки.</FieldDescription>
              </Field>
            </div>

            <div className="flex flex-col gap-3">
              <LevelBlock level="view" enabled={s.view.enabled} onToggle={(v) => patch('view', { enabled: v })}>
                <Field>
                  <FieldLabel htmlFor="bc-vshare">Заходят за день, % подписчиков</FieldLabel>
                  <Input id="bc-vshare" type="number" min={1} max={100} value={s.view.share} onChange={(e) => patch('view', { share: Number(e.target.value) })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="bc-vposts">Постов за заход</FieldLabel>
                  <Input id="bc-vposts" type="number" min={1} max={5} value={s.view.posts} onChange={(e) => patch('view', { posts: Number(e.target.value) })} />
                  <FieldDescription>Не больше одного захода в день на аккаунт.</FieldDescription>
                </Field>
              </LevelBlock>

              <LevelBlock level="react" enabled={s.react.enabled} onToggle={(v) => patch('react', { enabled: v })}>
                <Field>
                  <FieldLabel htmlFor="bc-rshare">Шанс реакции, % подписчиков</FieldLabel>
                  <Input id="bc-rshare" type="number" min={1} max={100} value={s.react.share} onChange={(e) => patch('react', { share: Number(e.target.value) })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="bc-rday">Не больше реакций в сутки</FieldLabel>
                  <Input id="bc-rday" type="number" min={1} max={200} value={s.react.perDay} onChange={(e) => patch('react', { perDay: Number(e.target.value) })} />
                </Field>
                <Field className="sm:col-span-2">
                  <FieldLabel>Реакции</FieldLabel>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    value={s.react.emojis}
                    onValueChange={(v) => v.length && patch('react', { emojis: v as string[] })}
                    className="flex-wrap justify-start"
                    aria-label="Какие реакции ставить"
                  >
                    {BOOST_EMOJIS.map((e) => (
                      <ToggleGroupItem key={e} value={e} className="size-9 text-base" aria-label={`Реакция ${e}`}>
                        {e}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  <FieldDescription>Аккаунт реагирует максимум на одном канале в день. Если канал не принимает реакцию — ставим 👍.</FieldDescription>
                </Field>
              </LevelBlock>

              <LevelBlock level="comment" enabled={s.comment.enabled} onToggle={(v) => patch('comment', { enabled: v })}>
                <Field>
                  <FieldLabel htmlFor="bc-cday">Комментариев в сутки</FieldLabel>
                  <Input id="bc-cday" type="number" min={1} max={30} value={s.comment.perDay} onChange={(e) => patch('comment', { perDay: Number(e.target.value) })} />
                  <FieldDescription>Один наш комментарий на пост, аккаунт — не чаще раза в день.</FieldDescription>
                </Field>
                <Field data-invalid={!!errors.model || undefined}>
                  <FieldLabel htmlFor="bc-model">Модель</FieldLabel>
                  <ModelPicker id="bc-model" value={s.comment.model} onChange={(v) => patch('comment', { model: v })} invalid={!!errors.model} />
                  {errors.model ? <FieldError>{errors.model}</FieldError> : <FieldDescription>Пусто — модель по умолчанию.</FieldDescription>}
                </Field>
                <Field className="sm:col-span-2">
                  <FieldLabel htmlFor="bc-prompt">Как писать комментарии</FieldLabel>
                  <Textarea id="bc-prompt" rows={5} value={s.comment.prompt} onChange={(e) => patch('comment', { prompt: e.target.value })} />
                  <FieldDescription>Нужно обсуждение у канала. Рекламные посты и розыгрыши AI пропускает сам.</FieldDescription>
                </Field>
              </LevelBlock>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor="bc-from">Активны с, ч</FieldLabel>
                <Input id="bc-from" type="number" min={0} max={23} value={s.hours.from} onChange={(e) => patch('hours', { from: Number(e.target.value) })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="bc-to">до, ч</FieldLabel>
                <Input id="bc-to" type="number" min={1} max={24} value={s.hours.to} onChange={(e) => patch('hours', { to: Number(e.target.value) })} />
              </Field>
              <Field orientation="horizontal" className="self-end pb-2">
                <Switch id="bc-enabled" checked={draft.enabled} onCheckedChange={(v) => setDraft((d) => ({ ...d, enabled: !!v }))} />
                <FieldLabel htmlFor="bc-enabled">Раскачка включена</FieldLabel>
              </Field>
            </div>
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              {campaign ? 'Сохранить' : 'Добавить канал'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
