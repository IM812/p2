'use client'

import { useState } from 'react'
import { CheckIcon, CopyIcon, TerminalIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocalAgent } from '@/lib/api/hooks'
import { cn } from '@/lib/utils'

function CommandRow({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={value}>
        {value}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`Скопировать: ${label}`}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  )
}

/**
 * Shows whether the local agent is connected and how to start it. Once online, my.telegram.org requests go out from
 * the user's own (home) IP automatically, which is what Telegram requires for creating an application.
 */
export function LocalAgentPanel() {
  const { data } = useLocalAgent()
  const [showSetup, setShowSetup] = useState(false)
  const online = !!data?.online
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const run = data ? `curl -fsSL "${origin}/api/agent/script?t=${data.token}" | bash` : ''
  const install = data ? `curl -fsSL "${origin}/api/agent/script?t=${data.token}&install=1" | bash` : ''

  return (
    <div className="flex flex-col gap-2.5 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn('size-2 shrink-0 rounded-full', online ? 'bg-primary' : 'bg-muted-foreground/40')}
            aria-hidden
          />
          <div className="flex min-w-0 flex-col">
            <span className="text-sm font-medium">{online ? 'Агент на вашем компьютере в сети' : 'Агент на вашем компьютере не запущен'}</span>
            <span className="text-xs leading-relaxed text-muted-foreground text-pretty">
              {online
                ? `Запросы к my.telegram.org пойдут с вашего домашнего IP${data?.info ? ` (${data.info})` : ''}. Просто нажмите «Получить код».`
                : 'Telegram создаёт приложения только с домашних IP. Агент делает всё сам с вашего компьютера — без hosts и браузера.'}
            </span>
          </div>
        </div>
        {!online && (
          <Button type="button" variant="outline" size="sm" onClick={() => setShowSetup((v) => !v)} aria-expanded={showSetup}>
            <TerminalIcon data-icon="inline-start" />
            Запустить
          </Button>
        )}
      </div>

      {!online && showSetup && data && (
        <div className="flex flex-col gap-3 text-sm leading-relaxed">
          <ol className="flex list-decimal flex-col gap-2.5 pl-5 marker:text-muted-foreground">
            <li>Выключите VPN на компьютере.</li>
            <li className="flex flex-col gap-1.5">
              <span>Откройте «Терминал» (macOS или Linux), вставьте команду и нажмите Enter. Окно не закрывайте, пока получаете API:</span>
              <CommandRow value={run} label="команда запуска агента" />
            </li>
            <li>Через пару секунд здесь загорится «Агент в сети» — нажмите «Получить код» ниже, дальше всё автоматически.</li>
          </ol>
          <div className="flex flex-col gap-1.5 border-t pt-3">
            <span className="text-xs text-muted-foreground">
              Чтобы агент всегда работал в фоне и запускался сам при входе в macOS, выполните вместо этого:
            </span>
            <CommandRow value={install} label="команда установки автозапуска" />
          </div>
        </div>
      )}
    </div>
  )
}
