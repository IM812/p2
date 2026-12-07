'use client'

import { useState } from 'react'
import { CheckIcon, KeyRoundIcon, MailWarningIcon, RotateCwIcon, ServerOffIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, revalidate, useAccount, useIntegrations } from '@/lib/api/hooks'
import { ServiceError, type AccountView } from '@/lib/api/service'
import { ApiCredentialsFields, type ApiCredentialsValue } from './api-credentials-fields'
import { describeDelivery, resendLabel, useResendCountdown } from './auth-code-delivery'

function useNeedsApi(account: AccountView | undefined) {
  const { data } = useIntegrations()
  return !!account && !!data && !account.apiId && !data.telegram.configured
}

function WorkerOfflineNotice({ account }: { account: AccountView }) {
  if (!useNeedsApi(account)) return null
  return (
    <Alert variant="destructive">
      <ServerOffIcon />
      <AlertTitle>Не указан Telegram API</AlertTitle>
      <AlertDescription>Без API ID и API Hash Telegram не отправит код. Укажите их для этого аккаунта ниже.</AlertDescription>
    </Alert>
  )
}

/** Shown instead of the plain "request code" button when the account has no Telegram application yet. */
function ApiThenCodeForm({ account }: { account: AccountView }) {
  const [value, setValue] = useState<ApiCredentialsValue>({ apiId: '', apiHash: '' })
  const [errors, setErrors] = useState<{ apiId?: string; apiHash?: string; form?: string }>({})
  const [pending, setPending] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const v: typeof errors = {}
    if (!value.apiId) v.apiId = 'Укажите API ID'
    if (value.apiHash.length !== 32) v.apiHash = 'API Hash — ровно 32 символа'
    setErrors(v)
    if (Object.keys(v).length) return
    setPending(true)
    try {
      await api.updateAccount(account.id, { apiId: value.apiId, apiHash: value.apiHash })
      await api.startAccountAuth(account.id)
      await revalidate('account', 'accounts', 'events', 'setup')
      toast.success('API сохранён, запрос кода отправлен в Telegram')
    } catch (err) {
      if (err instanceof ServiceError && (err.field === 'apiId' || err.field === 'apiHash')) setErrors({ [err.field]: err.message })
      else setErrors({ form: errorMessage(err) })
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-3">
      <p className="text-sm text-muted-foreground">Укажите Telegram API этого аккаунта, чтобы Telegram отправил код подтверждения.</p>
      <ApiCredentialsFields idPrefix="auth" value={value} onChange={(v) => { setValue(v); setErrors({}) }} errors={errors} />
      {errors.form && <p className="text-sm text-destructive">{errors.form}</p>}
      <Button type="submit" className="self-start" disabled={pending}>
        {pending && <Spinner data-icon="inline-start" />}
        Сохранить и запросить код
      </Button>
    </form>
  )
}

/** Drives the real MTProto login: the worker sends the code, then verifies the code and the 2FA password. */
export function AccountAuthPanel({ accountId }: { accountId: string }) {
  const { data: account } = useAccount(accountId)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const needsApi = useNeedsApi(account)
  const resendIn = useResendCountdown(account?.authCode?.resendAt ?? null)

  async function run(fn: () => Promise<unknown>) {
    setPending(true)
    setFieldError(null)
    try {
      await fn()
      await revalidate('account', 'accounts')
    } catch (err) {
      setFieldError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  if (!account) return <Spinner />

  if (account.status === 'active') {
    return (
      <div className="flex flex-col items-start gap-2">
        <span className="flex size-8 items-center justify-center rounded-full bg-success-soft text-success">
          <CheckIcon aria-hidden className="size-4" />
        </span>
        <p className="text-sm font-medium">Аккаунт авторизован{account.username ? ` как @${account.username}` : ''}</p>
        <p className="text-sm text-muted-foreground">Список чатов загружается из Telegram. Назначьте чатам категорию и включите мониторинг.</p>
      </div>
    )
  }

  if (account.status === 'connecting') {
    return (
      <div className="flex flex-col gap-3" aria-live="polite">
        <p className="flex items-center gap-2 text-sm">
          <Spinner /> Выполняется запрос к Telegram…
        </p>
        <WorkerOfflineNotice account={account} />
      </div>
    )
  }

  if (account.status === 'code_required' && account.authCode?.type === 'email_setup_required') {
    return (
      <div className="flex flex-col items-start gap-3">
        <Alert>
          <MailWarningIcon />
          <AlertTitle>Telegram требует email для входа</AlertTitle>
          <AlertDescription>{account.lastError}</AlertDescription>
        </Alert>
        {fieldError && <p className="text-sm text-destructive">{fieldError}</p>}
        <Button disabled={pending} onClick={() => run(() => api.startAccountAuth(account.id))}>
          {pending && <Spinner data-icon="inline-start" />}
          Email добавлен — запросить код
        </Button>
      </div>
    )
  }

  if (account.status === 'code_required') {
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void run(() => api.submitAuthCode(account.id, code))
        }}
      >
        <Field data-invalid={!!(fieldError || account.lastError) || undefined}>
          <FieldLabel htmlFor="auth-code">Код из Telegram</FieldLabel>
          <Input
            id="auth-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="12345"
            autoFocus
          />
          {(fieldError || account.lastError) && <FieldError>{fieldError ?? account.lastError}</FieldError>}
          <FieldDescription>{account.authCode ? describeDelivery(account.authCode) : 'Код отправлен в приложение Telegram или по SMS.'}</FieldDescription>
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={pending || code.replace(/\D/g, '').length < 4}>
            {pending && <Spinner data-icon="inline-start" />}
            Подтвердить
          </Button>
          <Button type="button" variant="ghost" disabled={pending || resendIn > 0} onClick={() => run(() => api.resendAuthCode(account.id))}>
            <RotateCwIcon data-icon="inline-start" />
            {resendLabel(account.authCode)}
            {resendIn > 0 && <span className="tabular-nums text-muted-foreground">через {resendIn} с</span>}
          </Button>
        </div>
        <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
          Код приходит в приложение Telegram на другом вашем устройстве — в служебный чат «Telegram», а не по SMS. Если его нет, нажмите «{resendLabel(account.authCode)}».
        </p>
      </form>
    )
  }

  if (account.status === 'password_required') {
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api.submitAuthPassword(account.id, password)
            setPassword('')
          })
        }}
      >
        <Field data-invalid={!!(fieldError || account.lastError) || undefined}>
          <FieldLabel htmlFor="auth-password">Пароль двухэтапной проверки</FieldLabel>
          <Input id="auth-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          {fieldError || account.lastError ? (
            <FieldError>{fieldError ?? account.lastError}</FieldError>
          ) : (
            <FieldDescription>Пароль используется для одной проверки и не сохраняется.</FieldDescription>
          )}
        </Field>
        <Button type="submit" className="self-start" disabled={pending || !password}>
          {pending ? <Spinner data-icon="inline-start" /> : <KeyRoundIcon data-icon="inline-start" />}
          Войти
        </Button>
      </form>
    )
  }

  if (needsApi) return <ApiThenCodeForm account={account} />

  return (
    <div className="flex flex-col items-start gap-3">
      {account.lastError && <p className="text-sm text-destructive">{account.lastError}</p>}
      {fieldError && <p className="text-sm text-destructive">{fieldError}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={pending}
          onClick={() =>
            run(async () => {
              await api.startAccountAuth(account.id)
              toast.success('Запрашиваем код — статус обновится через несколько секунд')
            })
          }
        >
          {pending && <Spinner data-icon="inline-start" />}
          Получить код по номеру
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Код придёт в приложение Telegram на другом вашем устройстве.</p>
    </div>
  )
}
