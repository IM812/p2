'use client'

import { useState } from 'react'
import { KeyRoundIcon, RefreshCwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Section } from '@/components/shared/page-header'
import { CopyButton, RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useServiceMessages } from '@/lib/api/hooks'
import type { AccountView } from '@/lib/api/service'
import { formatDateTime } from '@/lib/format'

/** Telegram login codes live ~5 minutes; older ones are shown dimmed. */
const CODE_FRESH_MS = 5 * 60_000

export function AccountLoginCodes({ account }: { account: AccountView }) {
  const { data } = useServiceMessages(account.id)
  const [pending, setPending] = useState(false)
  const inFlight = data?.request?.status === 'pending' || data?.request?.status === 'running'
  const disabled = !account.hasSession
  const latest = data?.messages.find((m) => m.code) ?? null
  const fresh = latest ? Date.now() - new Date(latest.sentAt).getTime() < CODE_FRESH_MS : false
  const others = data?.messages.filter((m) => m !== latest) ?? []

  async function request() {
    setPending(true)
    try {
      await api.requestServiceMessages(account.id)
      await revalidate('service-messages', 'events')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(false)
    }
  }

  return (
    <Section
      title="Код для входа"
      description="Войдите в этот аккаунт на другом устройстве: Telegram пришлёт код сюда, и он появится ниже."
      actions={
        <Button size="sm" variant="outline" onClick={request} disabled={disabled || pending || inFlight}>
          {pending || inFlight ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          {latest ? 'Проверить ещё раз' : 'Получить код'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        {disabled && <p className="text-sm text-muted-foreground">Аккаунт не авторизован — сначала войдите в него в панели.</p>}

        {!disabled && latest && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border bg-muted/40 px-4 py-3" aria-live="polite">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                {fresh ? 'Код от Telegram' : 'Последний код — скорее всего, уже истёк'} · <RelativeTime iso={latest.sentAt} />
              </span>
              <span className={fresh ? 'font-mono text-3xl font-semibold tracking-[0.3em] tabular' : 'font-mono text-3xl font-semibold tracking-[0.3em] text-muted-foreground tabular'}>
                {latest.code}
              </span>
            </div>
            <CopyButton value={latest.code!} label="Скопировать код" />
          </div>
        )}

        {!disabled && !latest && (
          <div className="flex items-start gap-3 text-sm text-muted-foreground">
            <KeyRoundIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="text-pretty leading-relaxed">
              {inFlight
                ? 'Читаем сообщения от Telegram…'
                : 'Кодов пока нет. Начните вход на другом устройстве по номеру аккаунта, затем нажмите «Получить код».'}
            </p>
          </div>
        )}

        {data?.request?.status === 'failed' && data.request.error && (
          <Alert variant="destructive">
            <AlertDescription>Не удалось прочитать сообщения: {data.request.error}</AlertDescription>
          </Alert>
        )}

        {others.length > 0 && (
          <details className="group">
            <summary className="cursor-pointer text-sm text-muted-foreground hover:text-foreground">Другие сообщения от Telegram ({others.length})</summary>
            <ul className="mt-2 flex flex-col divide-y rounded-md border">
              {others.map((m) => (
                <li key={m.id} className="flex flex-col gap-1 px-3 py-2">
                  <span className="text-xs text-muted-foreground">{formatDateTime(m.sentAt)}</span>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed">{m.text}</p>
                </li>
              ))}
            </ul>
          </details>
        )}

        <p className="text-xs text-muted-foreground text-pretty">
          Код никому не передавайте. Сообщения от Telegram хранятся в панели 3 дня, коды действуют несколько минут.
        </p>
      </div>
    </Section>
  )
}
