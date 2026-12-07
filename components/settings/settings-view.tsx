'use client'

import { useState } from 'react'
import { KeyRoundIcon, ShieldCheckIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { IntegrationsPanel } from './integrations-panel'
import { ReportsPanel } from './reports-panel'
import { ServerlessPanel } from './serverless-panel'
import { DetailList, Mono } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useSettings } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import type { AppSettings } from '@/lib/types'

const TIMEZONES = [
  { value: 'Europe/Kaliningrad', label: 'Калининград (UTC+2)' },
  { value: 'Europe/Moscow', label: 'Москва (UTC+3)' },
  { value: 'Europe/Samara', label: 'Самара (UTC+4)' },
  { value: 'Asia/Yekaterinburg', label: 'Екатеринбург (UTC+5)' },
  { value: 'Asia/Novosibirsk', label: 'Новосибирск (UTC+7)' },
  { value: 'Asia/Vladivostok', label: 'Владивосток (UTC+10)' },
]


type NumKey = 'processingConcurrency' | 'telegramRequestDelayMs' | 'aiTimeoutSeconds' | 'messageRetentionDays' | 'eventRetentionDays' | 'sessionTimeoutMinutes' | 'chatSyncIntervalMinutes' | 'joinIntervalSeconds'

const LIMITS: Record<NumKey, [number, number]> = {
  processingConcurrency: [1, 32],
  telegramRequestDelayMs: [100, 5000],
  aiTimeoutSeconds: [5, 120],
  messageRetentionDays: [7, 365],
  eventRetentionDays: [7, 180],
  sessionTimeoutMinutes: [15, 1440],
  chatSyncIntervalMinutes: [5, 1440],
  joinIntervalSeconds: [30, 3600],
}

type Draft = Omit<AppSettings, NumKey> & Record<NumKey, string>

const toDraft = (s: AppSettings): Draft => ({
  ...s,
  ...(Object.fromEntries((Object.keys(LIMITS) as NumKey[]).map((k) => [k, String(s[k] ?? '')])) as Record<NumKey, string>),
})

function SimpleSelect({ id, value, onChange, options }: { id: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <Select items={options} value={value} onValueChange={(v) => v && onChange(String(v))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function SettingsForm({ settings }: { settings: AppSettings }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings))
  const [errors, setErrors] = useState<Partial<Record<keyof AppSettings, string>>>({})
  const [saving, setSaving] = useState(false)
  const initial = toDraft(settings)
  const dirty = (Object.keys(initial) as (keyof Draft)[]).some((k) => initial[k] !== draft[k])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors((e) => ({ ...e, [k]: undefined }))
  }

  function numField(k: NumKey, label: string, description: string, unit?: string) {
    const [min, max] = LIMITS[k]
    const err = errors[k]
    return (
      <Field data-invalid={!!err || undefined}>
        <FieldLabel htmlFor={`s-${k}`}>
          <span>
            {label}
            {unit && <span className="font-normal text-muted-foreground">{`, ${unit}`}</span>}
          </span>
        </FieldLabel>
        <Input
          id={`s-${k}`}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={draft[k]}
          onChange={(e) => set(k, e.target.value)}
          aria-invalid={!!err || undefined}
        />
        {err ? <FieldError>{err}</FieldError> : <FieldDescription>{description}</FieldDescription>}
      </Field>
    )
  }

  function switchField(k: 'autoRejoinKicked' | 'autoLeaveExtraChats', label: string, description: string) {
    return (
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
          <FieldDescription>{description}</FieldDescription>
        </FieldContent>
        <Switch id={`s-${k}`} checked={draft[k] ?? false} onCheckedChange={(v) => set(k, v)} />
      </Field>
    )
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const next: typeof errors = {}
    if (!draft.workspaceName.trim()) next.workspaceName = 'Укажите название пространства'
    const patch: Partial<AppSettings> = {}
    for (const k of Object.keys(LIMITS) as NumKey[]) {
      const n = Number(draft[k])
      const [min, max] = LIMITS[k]
      if (!Number.isInteger(n) || n < min || n > max) next[k] = `Целое число от ${min} до ${max}`
      else if (n !== settings[k]) patch[k] = n
    }
    setErrors(next)
    if (Object.keys(next).length) {
      toast.error('Проверьте выделенные поля')
      return
    }
    for (const k of ['workspaceName', 'timezone', 'defaultModel', 'autoRejoinKicked', 'autoLeaveExtraChats'] as const) {
      if (draft[k] !== settings[k]) (patch as Record<string, unknown>)[k] = k === 'workspaceName' ? draft[k].trim() : draft[k]
    }
    setSaving(true)
    try {
      await api.updateSettings(patch)
      await revalidate('settings', 'events')
      toast.success('Настройки сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title="Общие настройки">
          <FieldGroup className="p-4">
            <Field data-invalid={!!errors.workspaceName || undefined}>
              <FieldLabel htmlFor="s-workspace">Название пространства</FieldLabel>
              <Input id="s-workspace" value={draft.workspaceName} onChange={(e) => set('workspaceName', e.target.value)} aria-invalid={!!errors.workspaceName || undefined} />
              {errors.workspaceName && <FieldError>{errors.workspaceName}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor="s-tz">Часовой пояс</FieldLabel>
              <SimpleSelect id="s-tz" value={draft.timezone} onChange={(v) => set('timezone', v)} options={TIMEZONES} />
              <FieldDescription>Используется в отчётах и границах суток для лимитов заявок.</FieldDescription>
            </Field>
          </FieldGroup>
        </Section>

        <Section title="Обработка сообщений">
          <FieldGroup className="p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {numField('processingConcurrency', 'Параллельные обработчики', 'Сколько сообщений обрабатывается одновременно.')}
              {numField('telegramRequestDelayMs', 'Пауза между запросами', 'Снижает риск ограничений Telegram API.', 'мс')}
            </div>
          </FieldGroup>
        </Section>

        <Section title="Каталог чатов" description="Автоматическое вступление и контроль членства">
          <FieldGroup className="p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {numField('chatSyncIntervalMinutes', 'Сверять список чатов каждые', 'Как часто сравнивать реальные диалоги аккаунтов с каталогом.', 'мин')}
              {numField('joinIntervalSeconds', 'Пауза между вступлениями', 'Для одного аккаунта. Рекомендуется 300 с (5 мин) — так Telegram не ограничивает вступления.', 'с')}
            </div>
            {switchField('autoRejoinKicked', 'Вступать повторно после исключения', 'Если аккаунт пропал из чата каталога, система попробует вступить снова.')}
          </FieldGroup>
        </Section>

        <Section title="Запросы к нейросети" description="Провайдер и модель по умолчанию — в карточке «Нейросеть» выше">
          <FieldGroup className="p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {numField('aiTimeoutSeconds', 'Тайм-аут запроса', 'После тайм-аута сообщение получает статус ошибки.', 'с')}
            </div>
          </FieldGroup>
        </Section>

        <Section title="Хранение данных">
          <FieldGroup className="p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {numField('messageRetentionDays', 'Хранить сообщения', 'Заявки хранятся бессрочно.', 'дней')}
              {numField('eventRetentionDays', 'Хранить журнал событий', 'Старые записи удаляются ежедневно.', 'дней')}
            </div>
          </FieldGroup>
        </Section>

        <Section title="Безопасность">
          <FieldGroup className="p-4">
            {numField('sessionTimeoutMinutes', 'Завершать неактивную сессию через', 'Применяется при следующем входе.', 'мин')}
            <Field>
              <FieldLabel>Шифрование</FieldLabel>
              <div className="flex items-center gap-2 rounded-md border px-3 py-2">
                <KeyRoundIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm">Сессии Telegram и API-ключи</span>
                  <Mono className="truncate">AES-256-GCM · SESSION_ENCRYPTION_KEY</Mono>
                </div>
              </div>
              <FieldDescription>Ключ шифрования задаётся только на сервере. Если его сменить, аккаунты и ключи нужно будет ввести заново.</FieldDescription>
            </Field>
          </FieldGroup>
        </Section>
      </div>

      <div className="sticky bottom-0 -mx-4 flex items-center justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
        {dirty && <span className="mr-auto text-xs text-muted-foreground">Есть несохранённые изменения</span>}
        <Button type="button" variant="ghost" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(settings)); setErrors({}) }}>
          Отменить
        </Button>
        <Button type="submit" disabled={!dirty || saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить настройки
        </Button>
      </div>
    </form>
  )
}

export function SettingsView({ version }: { version: string }) {
  const { data, error, mutate } = useSettings()
  return (
    <>
      <PageHeader title="Настройки" description="Ключи Telegram и нейросети, модели, обработка и хранение данных. Изменения применяются без перезапуска." />
      <PageBody>
        <ServerlessPanel />
        <IntegrationsPanel />
        {error ? (
          <ErrorState error={error} onRetry={() => mutate()} />
        ) : !data ? (
          <div className="grid gap-4 xl:grid-cols-2">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-48 w-full" />
            ))}
          </div>
        ) : (
          <>
            <ReportsPanel key={`r-${JSON.stringify(data)}`} settings={data} />
            <SettingsForm key={JSON.stringify(data)} settings={data} />
          </>
        )}
        <Section title="О приложении">
          <div className="p-4">
            <DetailList
              items={[
                { label: 'Версия', value: <Mono className="text-foreground">{version}</Mono> },
                { label: 'Источник данных', value: 'Backend API · PostgreSQL' },
                { label: 'Telegram', value: 'MTProto (GramJS) · циклы на Vercel или постоянный Worker' },
                { label: 'AI', value: 'AI SDK · Vercel AI Gateway или OpenAI-совместимый API' },
              ]}
            />
          </div>
        </Section>
      </PageBody>
    </>
  )
}
