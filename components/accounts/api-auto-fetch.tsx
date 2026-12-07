'use client'

import { useState } from 'react'
import { CheckCircle2Icon, GlobeIcon, SparklesIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api/hooks'
import { ServiceError, type ApiCredentialsTarget } from '@/lib/api/service'
import { LocalAgentPanel } from './local-agent-panel'
import { MY_TELEGRAM_PINNED_IP, MyTelegramManualGuide } from './my-telegram-manual-guide'

export interface FetchedApiCredentials {
  apiId: string
  apiHash: string
  created: boolean
}

/** Only SOCKS/HTTP proxies can carry my.telegram.org traffic; MTProxy links are for MTProto only. */
export function isWebProxy(value: string) {
  const v = value.trim()
  return /^(socks[45]?|https?):\/\//i.test(v) && !/t(elegram)?\.me\/proxy/i.test(v)
}

/**
 * Gets API ID / API Hash from my.telegram.org on the user's behalf: the server requests a code for the phone
 * (directly, to the pinned Telegram IP), the user pastes the code, the server reads or creates the application.
 * When Telegram refuses the server's IP, the hosts-file guide is shown to do the same in the user's own browser.
 */
export function ApiAutoFetch({
  idPrefix,
  target,
  onFetched,
  hint,
}: {
  idPrefix: string
  /** null while the phone is not filled in yet. */
  target: ApiCredentialsTarget | null
  onFetched: (v: FetchedApiCredentials) => void | Promise<void>
  hint?: string
}) {
  const [sent, setSent] = useState<{ randomHash: string; phoneMasked: string; via: string | null; proxyUrl?: string } | null>(null)
  const [code, setCode] = useState('')
  const [proxy, setProxy] = useState('')
  const [proxyOpen, setProxyOpen] = useState(false)
  const [busy, setBusy] = useState<'send' | 'confirm' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [proxyError, setProxyError] = useState<string | null>(null)
  const [needsManual, setNeedsManual] = useState(false)
  const [done, setDone] = useState<FetchedApiCredentials | null>(null)

  const proxyUrl = proxy.trim() || undefined

  function handleError(err: unknown, fallback: string) {
    const message = err instanceof Error ? err.message : fallback
    if (err instanceof ServiceError && err.field === 'apiProxy') {
      setProxyError(message)
      setProxyOpen(true)
      setSent(null)
      setCode('')
    } else if (err instanceof ServiceError && err.field === 'apiManual') {
      setError(message)
      setNeedsManual(true)
      setSent(null)
      setCode('')
    } else {
      setError(message)
    }
  }

  async function send() {
    if (!target) return
    setBusy('send')
    setError(null)
    setProxyError(null)
    try {
      const res = await api.requestApiCredentialsCode({ ...target, proxyUrl })
      setSent({ ...res, proxyUrl })
      setCode('')
    } catch (err) {
      handleError(err, 'Не удалось отправить код')
    } finally {
      setBusy(null)
    }
  }

  async function confirm() {
    if (!target || !sent) return
    if (code.trim().length < 4) {
      setError('Вставьте код из сообщения Telegram')
      return
    }
    setBusy('confirm')
    setError(null)
    setProxyError(null)
    try {
      const result = await api.fetchApiCredentials({ ...target, proxyUrl: sent.proxyUrl }, sent.randomHash, code.trim())
      await onFetched(result)
      setDone(result)
      setSent(null)
      setCode('')
    } catch (err) {
      handleError(err, 'Не удалось получить данные')
    } finally {
      setBusy(null)
    }
  }

  if (done) {
    return (
      <div className="flex items-start gap-2.5 rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-sm">
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">API получен автоматически</span>
          <span className="text-xs text-muted-foreground">
            API ID <span className="font-mono text-foreground">{done.apiId}</span>
            {done.created ? ' · на my.telegram.org создано новое приложение' : ' · взято существующее приложение'}
          </span>
        </div>
        <Button type="button" variant="ghost" size="xs" onClick={() => setDone(null)}>
          Ещё раз
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <LocalAgentPanel />
      <div className="flex flex-col gap-3 rounded-md border bg-muted/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">Получить API автоматически</span>
            <span className="text-xs leading-relaxed text-muted-foreground text-pretty">
              {hint ?? `Система войдёт на my.telegram.org с этим номером через ${MY_TELEGRAM_PINNED_IP}, сама создаст приложение и заберёт API ID и API Hash.`}
            </span>
          </div>
          {!sent && (
            <Button type="button" variant="secondary" size="sm" disabled={!target || !!busy} onClick={() => void send()}>
              {busy === 'send' ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
              Получить код
            </Button>
          )}
        </div>

        {!sent &&
          (proxyOpen ? (
            <Field data-invalid={!!proxyError || undefined}>
              <FieldLabel htmlFor={`${idPrefix}-api-proxy`}>Прокси для my.telegram.org</FieldLabel>
              <Input
                id={`${idPrefix}-api-proxy`}
                value={proxy}
                onChange={(e) => {
                  setProxy(e.target.value)
                  setProxyError(null)
                }}
                placeholder="Пусто — напрямую, без прокси"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                aria-invalid={!!proxyError || undefined}
              />
              {proxyError ? (
                <FieldError>{proxyError}</FieldError>
              ) : (
                <FieldDescription>Необязательно. Оставьте пустым, чтобы идти напрямую. Свой SOCKS5/HTTP-прокси имеет смысл только если он резидентный российский.</FieldDescription>
              )}
            </Field>
          ) : (
            <Button type="button" variant="link" size="xs" className="h-auto self-start px-0" onClick={() => setProxyOpen(true)}>
              <GlobeIcon data-icon="inline-start" />
              Напрямую, без прокси · указать свой
            </Button>
          ))}

        {sent && (
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor={`${idPrefix}-api-code`}>Код для my.telegram.org</FieldLabel>
            <div className="flex gap-2">
              <Input
                id={`${idPrefix}-api-code`}
                value={code}
                autoFocus
                autoComplete="one-time-code"
                spellCheck={false}
                placeholder="Например, aB3dE-fG7h"
                className="font-mono"
                onChange={(e) => {
                  setCode(e.target.value.replace(/\s/g, '').slice(0, 32))
                  setError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  void confirm()
                }}
                aria-invalid={!!error || undefined}
              />
              <Button type="button" disabled={!!busy} onClick={() => void confirm()}>
                {busy === 'confirm' && <Spinner data-icon="inline-start" />}
                {busy === 'confirm' ? 'Создаём…' : 'Подтвердить'}
              </Button>
            </div>
            {error ? (
              <FieldError>{error}</FieldError>
            ) : busy === 'confirm' ? (
              <FieldDescription>Входим и создаём приложение — до минуты, не закрывайте окно.</FieldDescription>
            ) : (
              <FieldDescription>
                Код отправлен на {sent.phoneMasked}
                {sent.via ? ` (${sent.via})` : ''}. Он придёт <strong className="font-medium text-foreground">в Telegram</strong> от официального аккаунта «Telegram», а не по SMS. Это не код входа в аккаунт.
              </FieldDescription>
            )}
            <Button type="button" variant="link" size="xs" className="h-auto self-start px-0" disabled={!!busy} onClick={() => setSent(null)}>
              Отправить код заново
            </Button>
          </Field>
        )}

        {!sent && error && <p className="text-xs leading-relaxed text-destructive">{error}</p>}
        {!sent && !target && <p className="text-xs text-muted-foreground">Сначала введите номер телефона.</p>}
      </div>

      <MyTelegramManualGuide key={needsManual ? 'open' : 'closed'} defaultOpen={needsManual} />
    </div>
  )
}
