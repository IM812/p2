'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { FilterSelect } from '@/components/shared/table-controls'
import { api, revalidate, useAccount, useIntegrations } from '@/lib/api/hooks'
import { useCategoryOptions } from '@/lib/api/options'
import { ServiceError } from '@/lib/api/service'
import type { AccountStatus } from '@/lib/types'
import { cn } from '@/lib/utils'
import { AccountAuthPanel } from './account-auth-panel'
import { ApiAutoFetch } from './api-auto-fetch'
import { ApiCredentialsFields, type ApiCredentialsValue } from './api-credentials-fields'

const STEPS = ['Данные аккаунта', 'Код из Telegram', 'Пароль 2FA', 'Готово'] as const

function stepFor(status: AccountStatus | undefined) {
  if (status === 'active') return 3
  if (status === 'password_required') return 2
  return 1
}

export function AddAccountDialog() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [mode, setMode] = useState<'code' | 'session'>('code')
  const [session, setSession] = useState('')
  const [proxy, setProxy] = useState('')
  const [workCategoryId, setWorkCategoryId] = useState<string | undefined>()
  const categories = useCategoryOptions()
  const [creds, setCreds] = useState<ApiCredentialsValue>({ apiId: '', apiHash: '' })
  const [errors, setErrors] = useState<{ name?: string; phone?: string; session?: string; proxy?: string; apiId?: string; apiHash?: string; form?: string }>({})
  const [pending, setPending] = useState(false)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const { data: created } = useAccount(createdId)
  const { data: integrations } = useIntegrations()
  const sharedApi = !!integrations?.telegram.configured
  const step = createdId ? stepFor(created?.status) : 0

  function reset() {
    setName('')
    setPhone('')
    setMode('code')
    setSession('')
    setProxy('')
    setWorkCategoryId(undefined)
    setCreds({ apiId: '', apiHash: '' })
    setErrors({})
    setCreatedId(null)
  }

  function openDialog() {
    reset()
    setOpen(true)
  }

  function close() {
    if (pending) return
    setOpen(false)
    setTimeout(reset, 200)
  }

  async function create(e: React.FormEvent) {
    e.preventDefault()
    const v: typeof errors = {}
    if (!name.trim()) v.name = 'Укажите название, по которому аккаунт будет отличаться в списке'
    const bySession = mode === 'session'
    if (bySession) {
      if (!session.trim()) v.session = 'Вставьте строковую сессию'
      if (phone.trim() && phone.replace(/\D/g, '').length < 10) v.phone = 'Введите номер в международном формате или оставьте поле пустым'
    } else if (phone.replace(/\D/g, '').length < 10) v.phone = 'Введите номер в международном формате, например +7 999 123 45 67'
    const anyCreds = !!(creds.apiId || creds.apiHash)
    if (anyCreds || !sharedApi) {
      if (!creds.apiId) v.apiId = 'Укажите API ID'
      if (creds.apiHash.length !== 32) v.apiHash = 'API Hash — ровно 32 символа'
    }
    setErrors(v)
    if (Object.keys(v).length) return
    setPending(true)
    try {
      if (bySession) {
        const acc = await api.importAccountSession({
          displayName: name,
          session,
          phone: phone.trim() || undefined,
          proxyUrl: proxy.trim() || undefined,
          workCategoryId: workCategoryId ?? null,
          ...(anyCreds ? { apiId: creds.apiId, apiHash: creds.apiHash } : {}),
        })
        await revalidate('accounts', 'overview', 'events')
        setCreatedId(acc.id)
        return
      }
      const acc = await api.createAccount({
        displayName: name,
        phone,
        proxyUrl: proxy.trim() || undefined,
        workCategoryId: workCategoryId ?? null,
        ...(anyCreds ? { apiId: creds.apiId, apiHash: creds.apiHash } : {}),
      })
      await revalidate('accounts', 'overview', 'events')
      setCreatedId(acc.id)
    } catch (err) {
      if (err instanceof ServiceError && err.field === 'session') setErrors({ session: err.message })
      else if (err instanceof ServiceError && err.field === 'phone') setErrors({ phone: err.message })
      else if (err instanceof ServiceError && err.field === 'proxyUrl') setErrors({ proxy: err.message })
      else if (err instanceof ServiceError && err.field === 'displayName') setErrors({ name: err.message })
      else if (err instanceof ServiceError && (err.field === 'apiId' || err.field === 'apiHash')) setErrors({ [err.field]: err.message })
      else setErrors({ form: err instanceof Error ? err.message : 'Не удалось сохранить' })
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <Button onClick={openDialog}>
        <PlusIcon data-icon="inline-start" />
        Добавить аккаунт
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (o) openDialog()
          else close()
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Подключение Telegram-аккаунта</DialogTitle>
            <DialogDescription>Аккаунт будет читать сообщения из чатов, в которых он состоит. Вход выполняется через MTProto на сервере.</DialogDescription>
          </DialogHeader>

          <ol className="grid grid-cols-4 gap-1" aria-label="Шаги подключения">
            {STEPS.map((s, i) => (
              <li key={s} className="flex flex-col gap-1.5" aria-current={i === step ? 'step' : undefined}>
                <span className={cn('h-1 rounded-full', i <= step ? 'bg-primary' : 'bg-muted')} />
                <span className={cn('text-[11px] leading-tight', i === step ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                  {i + 1}. {s}
                </span>
              </li>
            ))}
          </ol>

          {!createdId ? (
            <form id="acc-create" onSubmit={create}>
              <FieldGroup>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="group" aria-label="Способ входа">
                  {([['code', 'По коду из Telegram'], ['session', 'По готовой сессии']] as const).map(([id, label]) => (
                    <Button key={id} type="button" size="sm" variant={mode === id ? 'default' : 'ghost'} aria-pressed={mode === id} onClick={() => setMode(id)}>
                      {label}
                    </Button>
                  ))}
                </div>
                <Field data-invalid={!!errors.name || undefined}>
                  <FieldLabel htmlFor="acc-name">Название в системе</FieldLabel>
                  <Input id="acc-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, Мониторинг · Москва 3" aria-invalid={!!errors.name || undefined} autoFocus />
                  {errors.name && <FieldError>{errors.name}</FieldError>}
                </Field>
                <Field>
                  <FieldLabel>
                    Категория работы <span className="font-normal text-muted-foreground">(необязательно)</span>
                  </FieldLabel>
                  <FilterSelect label="Категория работы" value={workCategoryId} onChange={setWorkCategoryId} options={categories} allLabel="Без категории" className="w-full" />
                  <FieldDescription>
                    {name.trim() && workCategoryId
                      ? <>В списках аккаунт будет подписан как «{name.trim()} ({categories.find((c) => c.value === workCategoryId)?.label})».</>
                      : 'Будет указана в скобках после названия, чтобы не путать аккаунты. Можно поменять позже.'}
                  </FieldDescription>
                </Field>
                {mode === 'session' && (
                  <Field data-invalid={!!errors.session || undefined}>
                    <FieldLabel htmlFor="acc-session">Строковая сессия</FieldLabel>
                    <Textarea
                      id="acc-session"
                      value={session}
                      onChange={(e) => setSession(e.target.value)}
                      placeholder="1BVtsOK4Bu…"
                      rows={4}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono text-xs"
                      aria-invalid={!!errors.session || undefined}
                    />
                    {errors.session ? <FieldError>{errors.session}</FieldError> : <FieldDescription>Формат GramJS / Telethon (StringSession), начинается с «1». Код из Telegram не понадобится.</FieldDescription>}
                  </Field>
                )}
                <Field data-invalid={!!errors.phone || undefined}>
                  <FieldLabel htmlFor="acc-phone">
                    Номер телефона {mode === 'session' && <span className="font-normal text-muted-foreground">(необязательно)</span>}
                  </FieldLabel>
                  <Input id="acc-phone" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+7 999 123 45 67" aria-invalid={!!errors.phone || undefined} />
                  {errors.phone ? <FieldError>{errors.phone}</FieldError> : <FieldDescription>{mode === 'session' ? 'Если не указан, номер будет прочитан из Telegram.' : 'После нажатия «Получить код» Telegram отправит код подтверждения на этот номер.'}</FieldDescription>}
                </Field>
                {mode === 'code' && (
                  <ApiAutoFetch
                    key={phone.replace(/\D/g, '')}
                    idPrefix="acc-new"
                    target={phone.replace(/\D/g, '').length >= 10 ? { phone } : null}
                    onFetched={(v) => {
                      setCreds({ apiId: v.apiId, apiHash: v.apiHash })
                      setErrors((e) => ({ ...e, apiId: undefined, apiHash: undefined, phone: undefined }))
                    }}
                  />
                )}
                <ApiCredentialsFields
                  idPrefix="acc-new"
                  value={creds}
                  onChange={(v) => {
                    setCreds(v)
                    setErrors((e) => ({ ...e, apiId: undefined, apiHash: undefined }))
                  }}
                  errors={errors}
                  optional={sharedApi}
                />
                <Field data-invalid={!!errors.proxy || undefined}>
                  <FieldLabel htmlFor="acc-proxy-new">
                    Прокси MTProto <span className="font-normal text-muted-foreground">(необязательно)</span>
                  </FieldLabel>
                  <Input id="acc-proxy-new" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="tg://proxy?server=…&port=443&secret=…" autoComplete="off" spellCheck={false} className="font-mono text-xs" aria-invalid={!!errors.proxy || undefined} />
                  {errors.proxy ? <FieldError>{errors.proxy}</FieldError> : <FieldDescription>Код и вся дальнейшая работа аккаунта пойдут через этот прокси. Пусто — прокси Worker по умолчанию.</FieldDescription>}
                </Field>
                {errors.form && <p className="text-sm text-destructive">{errors.form}</p>}
              </FieldGroup>
            </form>
          ) : (
            <AccountAuthPanel accountId={createdId} />
          )}

          <DialogFooter>
            {!createdId ? (
              <>
                <Button variant="outline" disabled={pending} onClick={close}>Отмена</Button>
                <Button type="submit" form="acc-create" disabled={pending}>
                  {pending && <Spinner data-icon="inline-start" />}
                  {mode === 'session' ? 'Войти по сессии' : 'Получить код'}
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={close}>{step === 3 ? 'Закрыть' : 'Продолжить позже'}</Button>
                <Button
                  onClick={() => {
                    const href = `/accounts/${createdId}${step === 3 ? '?tab=chats' : ''}`
                    close()
                    router.push(href)
                  }}
                >
                  {step === 3 ? 'Перейти к чатам' : 'Открыть аккаунт'}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
