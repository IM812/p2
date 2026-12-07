'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { CategoryAccountsPicker } from '@/components/categories/category-accounts-picker'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useAccounts, useNeurocomment } from '@/lib/api/hooks'
import { type AccountView, ServiceError } from '@/lib/api/service'
import type { NeurocommentView } from '@/lib/neurocomment'
import { useCampaign } from './campaign-context'
import { NeurocommentChannels } from './neurocomment-channels'

/** Inside another page (the category tab) the body padding is already there. */
export const EMBEDDED_BODY = 'px-0 py-0 md:px-0 md:py-0'

export function NeurocommentSources({ embedded = false }: { embedded?: boolean }) {
  const { id } = useCampaign()
  const { data, error } = useNeurocomment(id)
  const { data: accounts } = useAccounts()
  if (error && !data) {
    return (
      <PageBody className={embedded ? EMBEDDED_BODY : undefined}>
        <ErrorState error={error} onRetry={() => revalidate('neurocomment')} />
      </PageBody>
    )
  }
  return (
    <PageBody className={embedded ? EMBEDDED_BODY : undefined}>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        {data ? (
          <SourcesForm
            key={JSON.stringify([
              data.accountIds,
              data.settings.minDelaySeconds,
              data.settings.maxDelaySeconds,
              data.settings.dailyLimitPerAccount,
              data.settings.dailyLimitPerChannel,
              data.settings.autoPause,
              data.settings.pauseAfterDeletions,
            ])}
            view={data}
            accounts={accounts}
          />
        ) : (
          <Skeleton className="h-[28rem] w-full rounded-xl" />
        )}
        <NeurocommentChannels channels={data?.channels} />
      </div>
    </PageBody>
  )
}

function SourcesForm({ view, accounts }: { view: NeurocommentView; accounts: AccountView[] | undefined }) {
  const initial = {
    minDelayMinutes: Math.round(view.settings.minDelaySeconds / 6) / 10,
    maxDelayMinutes: Math.round(view.settings.maxDelaySeconds / 6) / 10,
    dailyLimitPerAccount: view.settings.dailyLimitPerAccount,
    dailyLimitPerChannel: view.settings.dailyLimitPerChannel,
    pauseAfterDeletions: view.settings.pauseAfterDeletions,
  }
  const [draft, setDraft] = useState(initial)
  const [autoPause, setAutoPause] = useState(view.settings.autoPause)
  const [accountIds, setAccountIds] = useState(view.accountIds)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(initial) ||
    autoPause !== view.settings.autoPause ||
    accountIds.length !== view.accountIds.length ||
    accountIds.some((id) => !view.accountIds.includes(id))

  const set = (key: keyof typeof initial, v: number) => {
    setDraft((d) => ({ ...d, [key]: v }))
    setErrors((e) => ({ ...e, [key]: '' }))
  }
  const num = (key: keyof typeof initial) => ({
    type: 'number' as const,
    inputMode: 'decimal' as const,
    value: Number.isFinite(draft[key]) ? String(draft[key]) : '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, e.target.value === '' ? Number.NaN : Number(e.target.value)),
    'aria-invalid': !!errors[key] || undefined,
  })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    try {
      await api.updateNeurocomment(view.campaign.id, {
        accountIds,
        dailyLimitPerAccount: draft.dailyLimitPerAccount,
        dailyLimitPerChannel: draft.dailyLimitPerChannel,
        autoPause,
        pauseAfterDeletions: draft.pauseAfterDeletions,
        minDelaySeconds: Math.round(draft.minDelayMinutes * 60),
        maxDelaySeconds: Math.round(draft.maxDelayMinutes * 60),
      })
      await revalidate('neurocomment', 'neurocomment-campaigns')
      toast.success('Сохранено')
    } catch (err) {
      if (err instanceof ServiceError && err.field) {
        const field = err.field === 'minDelaySeconds' ? 'minDelayMinutes' : err.field === 'maxDelaySeconds' ? 'maxDelayMinutes' : err.field
        setErrors({ [field]: err.message })
      } else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="flex min-w-0 flex-col gap-4">
      <Section title="Аккаунты для публикации" description="Подключённые Telegram-аккаунты парсера. Комментарии публикуются по очереди, первым — тот, кто писал давнее всех">
        <div className="p-4">
          <CategoryAccountsPicker
            id="nc-accounts"
            title="Комментаторы"
            description="Перед первым комментарием аккаунт сам вступит в канал и его группу обсуждения. Один аккаунт может работать в нескольких проектах — дневной лимит считается по всем вместе."
            accounts={accounts}
            value={accountIds}
            onChange={(ids) => {
              setAccountIds(ids)
              setErrors((e) => ({ ...e, accountIds: '' }))
            }}
            emptyHint="Выберите хотя бы один аккаунт — без него публикация невозможна."
            error={errors.accountIds}
            note={(a) =>
              accountIds.includes(a.id) ? (
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {view.sentTodayByAccount[a.id] ?? 0}/{view.settings.dailyLimitPerAccount} сегодня
                </span>
              ) : null
            }
          />
        </div>
      </Section>

      <Section title="Темп и лимиты" description="Соблюдение ограничений Telegram: случайная пауза, дневной лимит и автоматическое ожидание при FLOOD_WAIT">
        <FieldGroup className="grid gap-4 p-4 sm:grid-cols-3">
          <Field data-invalid={!!errors.minDelayMinutes || undefined}>
            <FieldLabel htmlFor="nc-min">Пауза после поста, от (мин)</FieldLabel>
            <Input id="nc-min" min={0} step={0.5} {...num('minDelayMinutes')} />
            {errors.minDelayMinutes && <FieldError>{errors.minDelayMinutes}</FieldError>}
          </Field>
          <Field data-invalid={!!errors.maxDelayMinutes || undefined}>
            <FieldLabel htmlFor="nc-max">до (мин)</FieldLabel>
            <Input id="nc-max" min={0} step={0.5} {...num('maxDelayMinutes')} />
            {errors.maxDelayMinutes ? <FieldError>{errors.maxDelayMinutes}</FieldError> : <FieldDescription>Публикация — не раньше случайного момента в этом окне.</FieldDescription>}
          </Field>
          <Field data-invalid={!!errors.dailyLimitPerAccount || undefined}>
            <FieldLabel htmlFor="nc-limit">В сутки на аккаунт</FieldLabel>
            <Input id="nc-limit" min={1} step={1} {...num('dailyLimitPerAccount')} />
            {errors.dailyLimitPerAccount && <FieldError>{errors.dailyLimitPerAccount}</FieldError>}
          </Field>
          <Field data-invalid={!!errors.dailyLimitPerChannel || undefined} className="sm:col-span-3">
            <FieldLabel htmlFor="nc-channel-limit">В сутки на канал</FieldLabel>
            <Input id="nc-channel-limit" min={0} step={1} className="sm:max-w-32" {...num('dailyLimitPerChannel')} />
            {errors.dailyLimitPerChannel ? (
              <FieldError>{errors.dailyLimitPerChannel}</FieldError>
            ) : (
              <FieldDescription>Сколько наших комментариев может быть в одном канале за день от всех аккаунтов вместе. 0 — без лимита.</FieldDescription>
            )}
          </Field>
        </FieldGroup>
      </Section>

      <Section
        title="Автопауза"
        description="Защита от банов: канал перестаёт комментироваться, как только там начинают реагировать на наши сообщения"
      >
        <FieldGroup className="flex flex-col gap-4 p-4">
          <Field orientation="horizontal">
            <Switch id="nc-autopause" checked={autoPause} onCheckedChange={setAutoPause} />
            <div className="flex flex-col gap-1">
              <FieldLabel htmlFor="nc-autopause">Ставить канал на паузу</FieldLabel>
              <FieldDescription>
                Если аккаунт забанили или ограничили в обсуждении либо модераторы удалили наш комментарий. Канал попадёт в список «На паузе», запланированные
                комментарии к нему отменятся. Без автопаузы забаненный аккаунт просто исключается для этого канала.
              </FieldDescription>
            </div>
          </Field>
          <Field data-invalid={!!errors.pauseAfterDeletions || undefined} data-disabled={!autoPause || undefined}>
            <FieldLabel htmlFor="nc-deletions">Удалённых комментариев до паузы</FieldLabel>
            <Input id="nc-deletions" min={1} max={20} step={1} className="sm:max-w-32" disabled={!autoPause} {...num('pauseAfterDeletions')} />
            {errors.pauseAfterDeletions ? (
              <FieldError>{errors.pauseAfterDeletions}</FieldError>
            ) : (
              <FieldDescription>За 7 дней. Опубликованные комментарии перепроверяются в течение 48 часов.</FieldDescription>
            )}
          </Field>
        </FieldGroup>
      </Section>

      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
        {dirty && (
          <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(initial); setAutoPause(view.settings.autoPause); setAccountIds(view.accountIds); setErrors({}) }} disabled={saving}>
            Отменить
          </Button>
        )}
      </div>
    </form>
  )
}
