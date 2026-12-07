'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangleIcon, ArrowLeftIcon, LogInIcon, PauseIcon, PlayIcon, PlugZapIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { MessagesTable } from '@/components/applications/messages-table'
import { ChatsTable } from '@/components/chats/chats-table'
import { EventsTable } from '@/components/events/events-table'
import { ActivityChart, Funnel } from '@/components/shared/activity-chart'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { PeriodToggle } from '@/components/shared/period-toggle'
import { CopyButton, DetailList, Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { api, errorMessage, isTransitional, revalidate, useAccount, useActivity, useIntegrations, useSystemStatus } from '@/lib/api/hooks'
import { cn } from '@/lib/utils'
import { ApiCredentialsFields, type ApiCredentialsValue } from './api-credentials-fields'
import { ServiceError, type AccountView } from '@/lib/api/service'
import { formatDateTime, formatNumber } from '@/lib/format'
import { accountStatusMeta } from '@/lib/labels'
import { readsChats, type Period } from '@/lib/types'
import { useSyncUrl } from '@/lib/url-state'
import { AccountActionsMenu, DisconnectDialog, setProcessing } from './account-actions'
import { AccountAuthPanel } from './account-auth-panel'
import { AccountLoginCodes } from './account-login-codes'
import { AccountName } from './account-name'
import { FilterSelect } from '@/components/shared/table-controls'
import { accountLabel, useAccountOptions, useCategoryOptions } from '@/lib/api/options'
import useSWR from 'swr'
import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { ApiAutoFetch } from './api-auto-fetch'
import { AccountRoleList } from './account-roles'
import { AccountRoleSelect } from './account-role-select'
import { humanizeError } from "@/lib/error-explain"

function SyncChatsButton({ account }: { account: AccountView }) {
  const [pending, setPending] = useState(false)
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending || !account.hasSession || account.status !== 'active'}
      onClick={async () => {
        setPending(true)
        try {
          await api.syncAccountChats(account.id)
          await revalidate('chats', 'account', 'accounts')
          toast.success('Список чатов обновлён')
          setTimeout(() => revalidate('chats', 'account', 'accounts'), 4000)
        } catch (e) {
          toast.error(errorMessage(e))
        } finally {
          setPending(false)
        }
      }}
    >
      {pending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
      Обновить список из Telegram
    </Button>
  )
}

function JoinChatForm({ account }: { account: AccountView }) {
  const [link, setLink] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = !account.hasSession || account.status !== 'active'

  async function join(e: React.FormEvent) {
    e.preventDefault()
    if (!link.trim()) return
    setPending(true)
    setError(null)
    try {
      await api.joinChat(account.id, link.trim())
      await revalidate('chats', 'account', 'accounts', 'events')
      setLink('')
      toast.success('Команда выполнена', { description: 'Новый чат появится в списке. Назначьте ему категорию и включите мониторинг.' })
    } catch (err) {
      if (err instanceof ServiceError && err.field === 'link') setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={join} noValidate className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 gap-2">
        <label htmlFor="join-link" className="sr-only">
          Ссылка на чат
        </label>
        <Input
          id="join-link"
          value={link}
          onChange={(e) => {
            setLink(e.target.value)
            setError(null)
          }}
          placeholder="@chat, https://t.me/chat или https://t.me/+приглашение"
          disabled={disabled}
          aria-invalid={!!error || undefined}
          className="h-8 min-w-0 max-w-md"
        />
        <Button type="submit" size="sm" variant="outline" disabled={disabled || pending || !link.trim()}>
          {pending ? <Spinner data-icon="inline-start" /> : <LogInIcon data-icon="inline-start" />}
          Вступить
        </Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </form>
  )
}

const TABS = [
  { value: 'overview', label: 'Обзор' },
  { value: 'chats', label: 'Подключённые чаты' },
  { value: 'processing', label: 'Обработка сообщений' },
  { value: 'events', label: 'Ошибки и события' },
  { value: 'settings', label: 'Настройки' },
]

function OverviewTab({ account }: { account: AccountView }) {
  const [period, setPeriod] = useState<Period>('7d')
  const { data } = useActivity({ accountId: account.id }, period)
  const handlerState =
    account.status === 'active'
      ? 'Обработчик работает'
      : account.status === 'paused'
        ? 'Обработчик приостановлен'
        : account.status === 'error'
          ? 'Обработчик остановлен из-за ошибки'
          : 'Обработчик не запущен'
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-3">
        <Section title="Сведения">
          <div className="p-4">
            <DetailList
              items={[
                { label: 'Статус', value: <StatusBadge meta={accountStatusMeta[account.status]} /> },
                { label: 'Обработчик', value: handlerState },
                {
                  label: 'Категория работы',
                  value: account.workCategoryName ?? (
                    <Link href="?tab=settings" className="text-muted-foreground hover:underline">
                      не задана
                    </Link>
                  ),
                },
                {
                  label: 'Роль',
                  value: (
                    <span className="flex flex-col gap-2">
                      <AccountRoleSelect accountId={account.id} accountName={account.displayName} role={account.role} withHint />
                      <AccountRoleList roles={account.roles} />
                    </span>
                  ),
                },
                { label: 'Username', value: account.username ? `@${account.username}` : <span className="text-muted-foreground">не задан</span> },
                {
                  label: 'Telegram ID',
                  value: (
                    <span className="inline-flex items-center gap-1">
                      <Mono className="text-foreground">{account.telegramId}</Mono>
                      {account.telegramId !== '—' && <CopyButton value={account.telegramId} label="Скопировать ID" />}
                    </span>
                  ),
                },
                {
                  label: 'Телефон',
                  value: (
                    <span className="inline-flex items-center gap-1">
                      <Mono className="text-foreground">{account.phone}</Mono>
                      <CopyButton value={account.phone} label="Скопировать номер" />
                    </span>
                  ),
                },
                {
                  label: 'Чаты',
                  value: (
                    <Link href="?tab=chats" className="text-primary hover:underline">
                      {readsChats(account.role)
                        ? `${account.activeChatsCount} в мониторинге из ${account.chatsCount}`
                        : `${account.chatsCount} · роль не парсит, сообщения отсюда не читаются`}
                    </Link>
                  ),
                },
                { label: 'Обработано', value: <span className="tabular">{formatNumber(account.messagesProcessed)} сообщений</span> },
                { label: 'Активность', value: <RelativeTime iso={account.lastActivityAt} /> },
                { label: 'Подключён', value: formatDateTime(account.createdAt) },
              ]}
            />
          </div>
        </Section>
        <Section title="Входящие сообщения" className="xl:col-span-2" actions={<PeriodToggle value={period} onChange={setPeriod} />} bodyClassName="p-3">
          <ActivityChart series={data?.series} height={220} />
        </Section>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <AccountLoginCodes account={account} />
        <Section title="Воронка обработки" description="Сообщения из чатов этого аккаунта за выбранный период">
          <div className="max-w-xl">
            <Funnel funnel={data?.funnel} />
          </div>
        </Section>
      </div>
    </div>
  )
}

function ProxySection({ account }: { account: AccountView }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<'save' | 'remove' | null>(null)
  const { data: status } = useSystemStatus()
  const worker = status?.workers.find((w) => w.online) ?? null
  const defaultProxy = worker?.defaultProxy ?? null

  async function apply(proxyUrl: string | null) {
    setSaving(proxyUrl ? 'save' : 'remove')
    setError(null)
    try {
      await api.updateAccount(account.id, { proxyUrl })
      await revalidate('account', 'accounts', 'events')
      setUrl('')
      toast.success(proxyUrl ? 'Прокси сохранён. Worker переподключит аккаунт через него.' : 'Прокси аккаунта удалён')
    } catch (err) {
      if (err instanceof ServiceError && err.field === 'proxyUrl') setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setSaving(null)
    }
  }

  return (
    <Section title="Прокси MTProto" description="Через этот прокси Worker подключает аккаунт к Telegram. Без своего прокси используется TELEGRAM_PROXY Worker, если он задан.">
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!url.trim()) return setError('Вставьте ссылку на прокси')
          void apply(url.trim())
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2">
          <span className="text-xs text-muted-foreground">Текущий</span>
          <span className="font-mono text-xs">
            {account.proxy ?? (defaultProxy ? `${defaultProxy} (по умолчанию Worker)` : worker ? 'Без прокси, прямое подключение' : 'Прокси Worker по умолчанию')}
          </span>
        </div>
        <Field data-invalid={!!error || undefined}>
          <FieldLabel htmlFor="acc-proxy">{account.proxy ? 'Заменить на' : 'Ссылка на прокси'}</FieldLabel>
          <Input
            id="acc-proxy"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="tg://proxy?server=…&port=443&secret=…"
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            aria-invalid={!!error || undefined}
          />
          {error ? (
            <FieldError>{error}</FieldError>
          ) : (
            <FieldDescription>Поддерживаются tg://proxy, https://t.me/proxy и socks5://. Секрет хранится на сервере и в панели не показывается.</FieldDescription>
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!!saving || !url.trim()}>
            {saving === 'save' && <Spinner data-icon="inline-start" />}
            Сохранить прокси
          </Button>
          {account.proxy && (
            <Button type="button" variant="ghost" disabled={!!saving} onClick={() => void apply(null)}>
              {saving === 'remove' && <Spinner data-icon="inline-start" />}
              Убрать свой прокси
            </Button>
          )}
        </div>
      </form>
    </Section>
  )
}

function SavedApiCredentials({ accountId, apiId, apiHashMasked }: { accountId: string; apiId: string; apiHashMasked: string | null }) {
  const [hash, setHash] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function reveal() {
    if (hash) return setHash(null)
    setLoading(true)
    try {
      const creds = await api.revealAccountApiCredentials(accountId)
      if (creds) setHash(creds.apiHash)
      else toast.error('Аккаунт использует общий API из Настроек')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <dl className="flex flex-col divide-y rounded-md border bg-muted/40 text-sm">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <dt className="text-xs text-muted-foreground">API ID</dt>
        <dd className="flex items-center gap-1">
          <span className="font-mono">{apiId}</span>
          <CopyButton value={apiId} label="Скопировать API ID" />
        </dd>
      </div>
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <dt className="text-xs text-muted-foreground">API Hash</dt>
        <dd className="flex min-w-0 items-center gap-1">
          <span className="truncate font-mono text-xs">{hash ?? apiHashMasked ?? '—'}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={hash ? 'Скрыть API Hash' : 'Показать API Hash'}
            disabled={loading}
            onClick={() => void reveal()}
          >
            {loading ? <Spinner /> : hash ? <EyeOffIcon /> : <EyeIcon />}
          </Button>
          {hash && <CopyButton value={hash} label="Скопировать API Hash" />}
        </dd>
      </div>
    </dl>
  )
}

export function ApiCredentialsSection({ account }: { account: AccountView }) {
  const [value, setValue] = useState<ApiCredentialsValue>({ apiId: account.apiId ?? '', apiHash: '' })
  const [errors, setErrors] = useState<{ apiId?: string; apiHash?: string }>({})
  const [saving, setSaving] = useState<'save' | 'reset' | null>(null)
  const { data: integrations } = useIntegrations()
  const dirty = value.apiId !== (account.apiId ?? '') || value.apiHash !== ''

  async function apply(reset: boolean) {
    const v: typeof errors = {}
    if (!reset) {
      if (!value.apiId) v.apiId = 'Укажите API ID'
      if (!account.apiHashMasked && value.apiHash.length !== 32) v.apiHash = 'API Hash — ровно 32 символа'
      if (value.apiHash && value.apiHash.length !== 32) v.apiHash = 'API Hash — ровно 32 символа'
    }
    setErrors(v)
    if (Object.keys(v).length) return
    setSaving(reset ? 'reset' : 'save')
    try {
      await api.updateAccount(account.id, reset ? { apiId: null } : { apiId: value.apiId, ...(value.apiHash ? { apiHash: value.apiHash } : {}) })
      await revalidate('account', 'accounts', 'events', 'setup')
      setValue({ apiId: reset ? '' : value.apiId, apiHash: '' })
      toast.success(reset ? 'Аккаунт использует общий Telegram API' : 'API ID и API Hash сохранены', {
        description: account.hasSession ? undefined : 'Теперь запросите код подтверждения.',
      })
    } catch (err) {
      if (err instanceof ServiceError && (err.field === 'apiId' || err.field === 'apiHash')) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(null)
    }
  }

  const current = account.apiId
    ? `API ID ${account.apiId} · ${account.apiHashMasked}`
    : integrations?.telegram.source === 'builtin'
      ? 'Встроенный Telegram Desktop (API ID 2040) — свой API не нужен'
      : integrations?.telegram.configured
        ? `Общий из Настроек (API ID ${integrations.telegram.apiId ?? '—'})`
      : 'Не задан'

  return (
    <Section title="Telegram API аккаунта" description="Приложение с my.telegram.org, через которое этот аккаунт входит в Telegram. У каждого аккаунта может быть своё.">
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void apply(false)
        }}
      >
        {account.apiId ? (
          <SavedApiCredentials accountId={account.id} apiId={account.apiId} apiHashMasked={account.apiHashMasked} />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2">
            <span className="text-xs text-muted-foreground">Текущий</span>
            <span className={cn('font-mono text-xs', !integrations?.telegram.configured && 'text-destructive')}>{current}</span>
          </div>
        )}
        <ApiAutoFetch
          idPrefix="acc-edit"
          target={{ accountId: account.id }}
          hint={`Войдём на my.telegram.org с номером ${account.phone} и сохраним API ID и API Hash в этот аккаунт.`}
          onFetched={async (v) => {
            await revalidate('account', 'accounts', 'events', 'setup')
            setValue({ apiId: v.apiId, apiHash: '' })
            setErrors({})
            toast.success(`API ID ${v.apiId} сохранён в аккаунт`)
          }}
        />
        <ApiCredentialsFields
          idPrefix="acc-edit"
          value={value}
          onChange={(v) => {
            setValue(v)
            setErrors({})
          }}
          errors={errors}
          hashPlaceholder={account.apiHashMasked ? `Сохранён: ${account.apiHashMasked}` : undefined}
        />
        {account.hasSession && <p className="text-xs text-muted-foreground">Авторизованная сессия сохранится. Новые значения применятся при следующем подключении.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!!saving || !dirty}>
            {saving === 'save' && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
          {account.apiId && (
            <Button type="button" variant="ghost" disabled={!!saving} onClick={() => void apply(true)}>
              {saving === 'reset' && <Spinner data-icon="inline-start" />}
              Использовать общий из Настроек
            </Button>
          )}
        </div>
      </form>
    </Section>
  )
}

function SettingsTab({ account }: { account: AccountView }) {
  const [name, setName] = useState(account.displayName)
  const [comment, setComment] = useState(account.comment)
  const [workCategoryId, setWorkCategoryId] = useState<string | undefined>(account.workCategoryId ?? undefined)
  const categories = useCategoryOptions()
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const router = useRouter()
  const categoryDirty = (workCategoryId ?? null) !== account.workCategoryId
  const dirty = name !== account.displayName || comment !== account.comment || categoryDirty

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await api.updateAccount(account.id, { displayName: name, comment, ...(categoryDirty ? { workCategoryId: workCategoryId ?? null } : {}) })
      await revalidate('account', 'accounts', 'chats', 'catalog')
      toast.success('Настройки аккаунта сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field === 'displayName') setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function run(action: 'pause' | 'resume') {
    setPending(action)
    try {
      await setProcessing(account, action)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Section title="Основные параметры">
        <form onSubmit={save} className="flex flex-col gap-4 p-4">
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="acc-display">Название в системе</FieldLabel>
              <Input id="acc-display" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!error || undefined} />
              {error && <FieldError>{error}</FieldError>}
            </Field>
            <Field>
              <FieldLabel>Категория работы</FieldLabel>
              <FilterSelect label="Категория работы" value={workCategoryId} onChange={setWorkCategoryId} options={categories} allLabel="Без категории" className="w-full" />
              <FieldDescription>
                Пишется в скобках после названия во всех списках. При добавлении чатов этой категории в каталог аккаунт выбирается автоматически.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="acc-comment">Комментарий</FieldLabel>
              <Textarea id="acc-comment" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Например, для каких регионов используется аккаунт" />
              <FieldDescription>Виден только администраторам.</FieldDescription>
            </Field>
          </FieldGroup>
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={!dirty || saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
            {dirty && (
              <Button type="button" variant="ghost" onClick={() => { setName(account.displayName); setComment(account.comment); setWorkCategoryId(account.workCategoryId ?? undefined); setError(null) }}>
                Отменить изменения
              </Button>
            )}
          </div>
        </form>
      </Section>

      <ApiCredentialsSection key={`${account.apiId}-${account.apiHashMasked}`} account={account} />

      <ProxySection account={account} />

      <Section title="Обработка и подключение">
        <div className="flex flex-col divide-y">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{account.status === 'paused' ? 'Возобновить обработку' : 'Приостановить обработку'}</span>
              <span className="text-xs text-muted-foreground">
                {account.status === 'paused'
                  ? 'Аккаунт снова начнёт получать сообщения. Мониторинг чатов нужно будет включить отдельно.'
                  : 'Мониторинг активных чатов будет остановлен, данные сохранятся.'}
              </span>
            </div>
            {account.status === 'paused' || account.status === 'error' ? (
              <Button variant="outline" size="sm" disabled={!!pending} onClick={() => run('resume')}>
                {pending === 'resume' ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                Возобновить
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={!!pending || account.status !== 'active'} onClick={() => run('pause')}>
                {pending === 'pause' ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
                Приостановить
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">Отключить аккаунт</span>
              <span className="text-xs text-muted-foreground">Сессия будет завершена. Для повторного подключения потребуется код из Telegram.</span>
            </div>
            {account.status === 'disconnected' ? (
              <Button variant="outline" size="sm" onClick={() => api.startAccountAuth(account.id).then(() => revalidate('account', 'accounts')).catch((e) => toast.error(errorMessage(e)))}>
                Подключить заново
              </Button>
            ) : (
              <Button variant="destructive" size="sm" onClick={() => setConfirm(true)}>
                <PlugZapIcon data-icon="inline-start" />
                Отключить
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">Удалить аккаунт</span>
              <span className="text-xs text-muted-foreground">Удаляются аккаунт, его чаты, сообщения и заявки. Сначала отключите аккаунт, чтобы завершить сессию в Telegram.</span>
            </div>
            <Button variant="destructive" size="sm" onClick={() => setConfirmDelete(true)}>
              <Trash2Icon data-icon="inline-start" />
              Удалить
            </Button>
          </div>
        </div>
      </Section>
      <DisconnectDialog account={account} open={confirm} onOpenChange={setConfirm} />
      <DeleteAccountDialog
        account={account}
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onDeleted={() => router.push('/accounts')}
      />
    </div>
  )
}

function DeleteAccountDialog({
  account,
  open,
  onOpenChange,
  onDeleted,
}: {
  account: AccountView
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted: () => void
}) {
  const [transferTo, setTransferTo] = useState<string | undefined>()
  const { data: catalog } = useSWR(open ? ['catalog', { accountId: account.id }] : null, () =>
    api.listCatalog({ accountId: account.id }),
  )
  const accountOptions = useAccountOptions().filter((o) => o.value !== account.id)
  const total = catalog?.length ?? 0
  const orphaned = catalog?.filter((c) => c.assignments.every((a) => a.accountId === account.id)).length ?? 0

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Удалить «${account.displayName}»?`}
      description="Действие необратимо: будут удалены все чаты, сообщения и заявки этого аккаунта."
      confirmLabel={transferTo ? 'Передать и удалить' : 'Удалить аккаунт'}
      destructive
      onConfirm={async () => {
        await api.deleteAccount(account.id, transferTo ?? null)
        await revalidate('accounts', 'overview', 'chats', 'events', 'catalog')
        toast.success(
          transferTo
            ? `Аккаунт «${account.displayName}» удалён, его чаты каталога переданы`
            : `Аккаунт «${account.displayName}» удалён`,
        )
        onDeleted()
      }}
    >
      {!catalog ? (
        <Skeleton className="h-16 w-full" />
      ) : total === 0 ? (
        <p className="text-muted-foreground">За аккаунтом нет чатов из каталога.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <Alert variant={orphaned && !transferTo ? 'destructive' : 'default'}>
            <AlertTriangleIcon />
            <AlertTitle>
              За аккаунтом закреплено чатов каталога: {total}
            </AlertTitle>
            <AlertDescription>
              {orphaned > 0
                ? `${orphaned} из них больше ни за кем не закреплены — без передачи они останутся без аккаунта.`
                : 'Все они закреплены и за другими аккаунтами.'}
            </AlertDescription>
          </Alert>
          <Field>
            <FieldLabel>Передать чаты аккаунту</FieldLabel>
            <FilterSelect
              label="Передать чаты аккаунту"
              value={transferTo}
              onChange={setTransferTo}
              options={accountOptions}
              allLabel="Не передавать"
              className="w-full max-w-none"
            />
            <FieldDescription>
              Выбранный аккаунт получит эти чаты в каталог и вступит в недостающие через очередь с паузами.
            </FieldDescription>
          </Field>
        </div>
      )}
    </ConfirmDialog>
  )
}

function BackButton() {
  const router = useRouter()
  const goBack = () => {
    if (window.history.length > 1) router.back()
    else router.push('/accounts')
  }
  return (
    <Button variant="outline" size="sm" onClick={goBack}>
      <ArrowLeftIcon data-icon="inline-start" />
      Назад
    </Button>
  )
}

export function AccountDetail({ id, initialTab }: { id: string; initialTab: string }) {
  const { data: account, error, mutate } = useAccount(id)
  const [tab, setTab] = useState(TABS.some((t) => t.value === initialTab) ? initialTab : 'overview')
  useSyncUrl({ tab: tab === 'overview' ? undefined : tab })

  if (error) {
    return (
      <PageBody>
        <ErrorState error={error} onRetry={() => mutate()} title="Аккаунт не загружен" />
        <Button variant="outline" className="self-start" render={<Link href="/accounts" />} nativeButton={false}>
          К списку аккаунтов
        </Button>
      </PageBody>
    )
  }

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Аккаунты', href: '/accounts' }, { label: account ? accountLabel(account) : '…' }]}
        title={account ? <AccountName name={account.displayName} category={account.workCategoryName} /> : <Skeleton className="h-6 w-56" />}
        meta={account && <StatusBadge meta={accountStatusMeta[account.status]} />}
        description={
          account ? (
            <>
              {account.username ? `@${account.username} · ` : ''}
              {account.activeChatsCount} из {account.chatsCount} чатов в мониторинге · активность: <RelativeTime iso={account.lastActivityAt} />
            </>
          ) : undefined
        }
        actions={
          <div className="flex items-center gap-2">
            <BackButton />
            {account && <AccountActionsMenu account={account} showOpen={false} />}
          </div>
        }
      />
      <PageBody>
        {account && (!account.hasSession || isTransitional(account.status)) && account.status !== 'disconnected' && (
          <Section title="Авторизация в Telegram" description="Вход по MTProto: код из Telegram, затем пароль 2FA, если он включён. Статус обновляется автоматически.">
            <div className="p-4">
              <AccountAuthPanel accountId={account.id} />
            </div>
          </Section>
        )}

        {account?.lastError && account.hasSession && (
          <Alert variant="destructive">
            <AlertTriangleIcon />
            <AlertTitle>{account.status === 'auth_required' ? 'Требуется авторизация' : 'Обработчик сообщает об ошибке'}</AlertTitle>
            <AlertDescription>
              {humanizeError(account.lastError)}{' '}
              <Link href="?tab=events" onClick={() => setTab('events')} className="underline underline-offset-2">
                Открыть события аккаунта
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {!account ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
            <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
              <TabsList variant="line" className="border-b">
                {TABS.map((t) => (
                  <TabsTrigger key={t.value} value={t.value} className="px-2.5 text-[13px]">
                    {t.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <TabsContent value="overview">
              <OverviewTab account={account} />
            </TabsContent>
            <TabsContent value="chats" className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">Группы и каналы, в которых состоит аккаунт. Назначьте категорию и включите мониторинг.</p>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <JoinChatForm account={account} />
                <SyncChatsButton account={account} />
              </div>
              <div className="overflow-hidden rounded-lg border bg-card">
                <ChatsTable fixed={{ accountId: account.id }} />
              </div>
            </TabsContent>
            <TabsContent value="processing">
              <div className="overflow-hidden rounded-lg border bg-card">
                <MessagesTable fixed={{ accountId: account.id }} initial={{ view: 'all' }} />
              </div>
            </TabsContent>
            <TabsContent value="events">
              <div className="overflow-hidden rounded-lg border bg-card">
                <EventsTable fixed={{ accountId: account.id }} />
              </div>
            </TabsContent>
            <TabsContent value="settings">
              <SettingsTab key={`${account.displayName}-${account.comment}-${account.workCategoryId}`} account={account} />
            </TabsContent>
          </Tabs>
        )}
      </PageBody>
    </>
  )
}
