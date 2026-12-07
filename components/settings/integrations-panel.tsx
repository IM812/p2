'use client'

import { useState } from 'react'
import { BotIcon, CheckCircle2Icon, CircleAlertIcon, PlusIcon, SendIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useBots, useIntegrations, useSettings } from '@/lib/api/hooks'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { ModelPicker } from '@/components/shared/model-picker'
import { TaskModelsForm } from '@/components/settings/task-models-form'
import { type BotView, type IntegrationsPatch, type IntegrationsStatus, ServiceError } from '@/lib/api/service'
import type { AppSettings } from '@/lib/types'

const PROVIDERS: { value: AppSettings['aiProvider']; label: string }[] = [
  { value: 'vercel-ai-gateway', label: 'Vercel AI Gateway' },
  { value: 'openai-compatible', label: 'OpenAI-совместимый API' },
]

const VSEGPT_URL = 'https://api.vsegpt.ru/v1'

const BASE_URL_HINTS = [
  { label: 'VseGPT', url: VSEGPT_URL },
  { label: 'OpenAI', url: 'https://api.openai.com/v1' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
]

const SOURCE_LABEL = { panel: 'Задано в панели', env: 'Из переменной окружения', platform: 'Vercel OIDC', builtin: 'Встроенный Telegram Desktop' } as const

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <Badge variant={ok ? 'secondary' : 'outline'} className={ok ? 'text-success' : 'text-warning'}>
      {ok ? <CheckCircle2Icon data-icon="inline-start" /> : <CircleAlertIcon data-icon="inline-start" />}
      {label}
    </Badge>
  )
}

function TelegramForm({ status }: { status: IntegrationsStatus }) {
  const [apiId, setApiId] = useState(status.telegram.apiId ?? '')
  const [apiHash, setApiHash] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const dirty = apiId !== (status.telegram.apiId ?? '') || apiHash !== ''

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const patch: IntegrationsPatch = {}
    if (apiId !== (status.telegram.apiId ?? '')) patch.telegramApiId = apiId.trim()
    if (apiHash) patch.telegramApiHash = apiHash.trim()
    setSaving(true)
    setErrors({})
    try {
      await api.updateIntegrations(patch)
      await revalidate('integrations', 'system')
      setApiHash('')
      toast.success('Telegram API сохранён')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <SendIcon aria-hidden className="size-4 text-muted-foreground" />
          Telegram API
        </span>
      }
      description="Нужен для входа аккаунтов. Получить: my.telegram.org → API development tools"
      actions={<StatusBadge ok={status.telegram.configured} label={status.telegram.configured ? SOURCE_LABEL[status.telegram.source ?? 'panel'] : 'Не настроен'} />}
    >
      <form onSubmit={save} noValidate>
        <FieldGroup className="p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={!!errors.telegramApiId || undefined}>
              <FieldLabel htmlFor="i-api-id">API ID</FieldLabel>
              <Input id="i-api-id" inputMode="numeric" autoComplete="off" placeholder="1234567" value={apiId} onChange={(e) => setApiId(e.target.value.replace(/\D/g, ''))} aria-invalid={!!errors.telegramApiId || undefined} />
              {errors.telegramApiId && <FieldError>{errors.telegramApiId}</FieldError>}
            </Field>
            <Field data-invalid={!!errors.telegramApiHash || undefined}>
              <FieldLabel htmlFor="i-api-hash">API Hash</FieldLabel>
              <Input
                id="i-api-hash"
                type="password"
                autoComplete="new-password"
                placeholder={status.telegram.apiHashMasked ? `Сохранён: ${status.telegram.apiHashMasked}` : '32 символа'}
                value={apiHash}
                onChange={(e) => setApiHash(e.target.value)}
                aria-invalid={!!errors.telegramApiHash || undefined}
              />
              {errors.telegramApiHash ? <FieldError>{errors.telegramApiHash}</FieldError> : <FieldDescription>Оставьте пустым, чтобы не менять.</FieldDescription>}
            </Field>
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!dirty || saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
          </div>
        </FieldGroup>
      </form>
    </Section>
  )
}

function ApplyModelButton({ model, disabled }: { model: string; disabled: boolean }) {
  const [busy, setBusy] = useState(false)
  async function apply() {
    setBusy(true)
    try {
      const { updated } = await api.applyDefaultModel()
      await revalidate('prompts', 'category-changes')
      toast.success(updated ? `Модель ${model} установлена в ${updated} промптах` : 'Все промпты уже используют эту модель')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2">
      <span className="text-xs text-muted-foreground">
        {disabled ? 'Сохраните, чтобы применить модель ко всем промптам.' : 'Применить модель по умолчанию ко всем существующим промптам.'}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => void apply()}>
        {busy && <Spinner data-icon="inline-start" />}
        Применить ко всем
      </Button>
    </div>
  )
}

function AiForm({ status }: { status: IntegrationsStatus }) {
  const [provider, setProvider] = useState(status.ai.provider)
  const [baseUrl, setBaseUrl] = useState(status.ai.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const { data: settings } = useSettings()
  const savedModel = settings?.defaultModel ?? ''
  const [model, setModel] = useState<string | null>(null)
  const currentModel = model ?? savedModel
  const modelChanged = model !== null && model !== savedModel
  const dirty = provider !== status.ai.provider || baseUrl !== status.ai.baseUrl || apiKey !== '' || modelChanged
  const storedInPanel = status.ai.keySource === 'panel'
  const isVseGpt = /vsegpt\.ru/i.test(baseUrl)

  async function submit(patch: IntegrationsPatch, done: string, nextModel?: string) {
    setSaving(true)
    setErrors({})
    try {
      if (Object.keys(patch).length) await api.updateIntegrations(patch)
      if (nextModel !== undefined) await api.updateSettings({ defaultModel: nextModel })
      await revalidate('integrations', 'system', 'settings', 'ai-models')
      setApiKey('')
      setModel(null)
      toast.success(done)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault()
    const patch: IntegrationsPatch = {}
    if (provider !== status.ai.provider) patch.aiProvider = provider
    if (baseUrl !== status.ai.baseUrl) patch.aiBaseUrl = baseUrl.trim()
    if (apiKey) patch.aiApiKey = apiKey.trim()
    void submit(patch, 'Настройки AI сохранены', modelChanged ? currentModel : undefined)
  }

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <BotIcon aria-hidden className="size-4 text-muted-foreground" />
          Нейросеть
        </span>
      }
      description="Провайдер и ключ для AI-проверок № 1 и № 2"
      actions={<StatusBadge ok={status.ai.configured} label={status.ai.configured ? SOURCE_LABEL[status.ai.keySource ?? 'panel'] : 'Не настроена'} />}
    >
      <form onSubmit={save} noValidate>
        <FieldGroup className="p-4">
          {status.ai.problem && (
            <Alert>
              <CircleAlertIcon />
              <AlertTitle>AI не будет работать</AlertTitle>
              <AlertDescription>{status.ai.problem}</AlertDescription>
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="i-provider">Провайдер</FieldLabel>
              <Select items={PROVIDERS} value={provider} onValueChange={(v) => v && setProvider(v as AppSettings['aiProvider'])}>
                <SelectTrigger id="i-provider" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {PROVIDERS.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {provider === 'vercel-ai-gateway'
                  ? 'Модели вида openai/gpt-5-mini, google/gemini-3.5-flash. На Vercel работает и без ключа.'
                  : isVseGpt
                    ? 'VseGPT: модели выбираются из его каталога, с ценами в ₽.'
                    : 'Любой сервис с API в формате OpenAI. Модель указывается так, как её называет сервис.'}
              </FieldDescription>
            </Field>
            <Field data-invalid={!!errors.aiApiKey || undefined}>
              <FieldLabel htmlFor="i-ai-key">API-ключ</FieldLabel>
              <Input
                id="i-ai-key"
                type="password"
                autoComplete="new-password"
                placeholder={status.ai.keyMasked ? `Сохранён: ${status.ai.keyMasked}` : 'sk-…'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                aria-invalid={!!errors.aiApiKey || undefined}
              />
              {errors.aiApiKey ? (
                <FieldError>{errors.aiApiKey}</FieldError>
              ) : (
                <FieldDescription>Хранится зашифрованным, в браузер не возвращается.</FieldDescription>
              )}
            </Field>
          </div>
          {provider === 'openai-compatible' && (
            <Field data-invalid={!!errors.aiBaseUrl || undefined}>
              <FieldLabel htmlFor="i-base-url">Base URL</FieldLabel>
              <Input id="i-base-url" type="url" placeholder="https://api.openai.com/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} aria-invalid={!!errors.aiBaseUrl || undefined} />
              {errors.aiBaseUrl ? (
                <FieldError>{errors.aiBaseUrl}</FieldError>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {BASE_URL_HINTS.map((h) => (
                    <Button key={h.url} type="button" variant="outline" size="xs" onClick={() => setBaseUrl(h.url)}>
                      {h.label}
                    </Button>
                  ))}
                </div>
              )}
            </Field>
          )}
          <Field data-invalid={!!errors.defaultModel || undefined}>
            <FieldLabel htmlFor="i-default-model">Модель по умолчанию</FieldLabel>
            {settings ? (
              <ModelPicker id="i-default-model" value={currentModel} onChange={setModel} invalid={!!errors.defaultModel} />
            ) : (
              <Skeleton className="h-9 w-full" />
            )}
            {errors.defaultModel ? (
              <FieldError>{errors.defaultModel}</FieldError>
            ) : (
              <FieldDescription>
                {baseUrl !== status.ai.baseUrl || provider !== status.ai.provider
                  ? 'Сохраните провайдера — список обновится моделями нового сервиса.'
                  : 'Список загружается у провайдера, ID моделей — как у него. Для новых категорий и ответов без своей модели.'}
              </FieldDescription>
            )}
          </Field>
          {settings && <ApplyModelButton model={savedModel} disabled={dirty} />}
          <div className="flex flex-wrap justify-end gap-2">
            {storedInPanel && (
              <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => void submit({ aiApiKey: '' }, 'Ключ удалён')}>
                Удалить ключ
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!dirty || saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
          </div>
        </FieldGroup>
      </form>
    </Section>
  )
}

function BotsForm() {
  const { data: bots } = useBots()
  const [token, setToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<BotView | null>(null)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!token.trim()) return
    setSaving(true)
    setError(null)
    try {
      const bot = await api.addBot(token.trim())
      await revalidate('bots', 'integrations', 'setup', 'bot-chats')
      setToken('')
      toast.success(`Бот @${bot.username} подключён`)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function remove(bot: BotView) {
    try {
      await api.deleteBot(bot.id)
      await revalidate('bots', 'integrations', 'setup', 'bot-chats', 'category', 'categories')
      toast.success(`Бот @${bot.username} отключён`)
    } catch (err) {
      toast.error(errorMessage(err))
      throw err
    }
  }

  const count = bots?.length ?? 0
  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <SendIcon aria-hidden className="size-4 text-muted-foreground" />
          Боты для заявок
        </span>
      }
      description="Присылают в группы категорий сообщения по ключам, заявки и переписку. Каждая категория выбирает своего бота."
      actions={<StatusBadge ok={count > 0} label={count ? `Подключено: ${count}` : 'Не подключены'} />}
    >
      <div className="flex flex-col gap-4 p-4">
        {!bots ? (
          <Skeleton className="h-16 w-full" />
        ) : bots.length > 0 ? (
          <ul className="flex flex-col divide-y rounded-md border">
            {bots.map((b) => (
              <li key={b.id} className="flex items-center gap-3 p-3">
                <BotIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2 truncate text-sm font-medium">
                    @{b.username || b.name}
                    {b.isDefault && (
                      <Badge variant="outline" className="font-normal">
                        по умолчанию
                      </Badge>
                    )}
                  </span>
                  <span className={b.problem ? 'truncate text-xs text-warning' : 'truncate text-xs text-muted-foreground'}>
                    {b.problem ?? `Групп: ${b.groups} · категорий: ${b.categories}`}
                  </span>
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Отключить @${b.username}`} onClick={() => setRemoving(b)}>
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <form onSubmit={add} noValidate>
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="i-bot-token">{count ? 'Добавить ещё бота' : 'Токен бота'}</FieldLabel>
              <div className="flex gap-2">
                <Input
                  id="i-bot-token"
                  type="password"
                  autoComplete="new-password"
                  placeholder="123456789:AA…"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  aria-invalid={!!error || undefined}
                />
                <Button type="submit" disabled={!token.trim() || saving}>
                  {saving ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
                  Добавить
                </Button>
              </div>
              {error ? (
                <FieldError>{error}</FieldError>
              ) : (
                <FieldDescription>
                  Токен из @BotFather проверяется в Telegram и хранится зашифрованным. Добавьте бота в группу — он сам напишет туда её ID, а группа появится в категории.
                </FieldDescription>
              )}
            </Field>
          </FieldGroup>
        </form>
      </div>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Отключить @${removing?.username ?? ''}?`}
        description={
            removing?.problem
              ? 'Удалять не нужно: чтобы починить бота, вставьте его токен в поле «Добавить» — группы и категории сохранятся.'
              : removing?.categories
                ? `Категорий с этим ботом: ${removing.categories}. Пока бота нет, они работают через бота по умолчанию. Если подключить этот бот снова тем же токеном, категории и группы вернутся к нему.`
                : 'Бот перестанет присылать сообщения. Если подключить его снова тем же токеном, группы восстановятся.'
        }
        confirmLabel="Отключить"
        destructive
        onConfirm={() => remove(removing!)}
      />
    </Section>
  )
}

export function IntegrationsPanel() {
  const { data, error, mutate } = useIntegrations()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) {
    return (
      <div className="grid gap-4 xl:grid-cols-2">
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {!data.encryptionKeyConfigured && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Не задан SESSION_ENCRYPTION_KEY</AlertTitle>
          <AlertDescription>Без него нельзя сохранить ключи и сессии Telegram. Добавьте переменную в настройках проекта Vercel.</AlertDescription>
        </Alert>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <TelegramForm key={`tg-${data.telegram.apiId}-${data.telegram.apiHashMasked}`} status={data} />
        <AiForm key={`ai-${data.ai.provider}-${data.ai.baseUrl}-${data.ai.keyMasked}`} status={data} />
        <TaskModelsForm />
        <BotsForm />
      </div>
    </div>
  )
}
