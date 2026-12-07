'use client'

import { useState } from 'react'
import { CheckIcon, ChevronDownIcon, CopyIcon, ExternalLinkIcon } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export const MY_TELEGRAM_PINNED_IP = '149.154.167.220'
const HOSTS_LINE = `${MY_TELEGRAM_PINNED_IP} my.telegram.org`

function Snippet({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{value}</code>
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
 * The hosts-file method: my.telegram.org only lets home (ISP) IPs create apps, so the user does it in their own
 * browser with VPN off and the domain pinned to a working Telegram front, then pastes API ID / Hash below.
 */
export function MyTelegramManualGuide({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const [os, setOs] = useState<'mac' | 'win'>('win')

  return (
    <div className="flex flex-col rounded-md border">
      <button
        type="button"
        className="flex items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Получить API вручную через hosts
        <ChevronDownIcon className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </button>

      {open && (
        <div className="flex flex-col gap-3 border-t px-3 py-3 text-sm leading-relaxed">
          <div className="flex gap-1 self-start rounded-md bg-muted p-0.5" role="tablist" aria-label="Система">
            {(['win', 'mac'] as const).map((k) => (
              <Button key={k} type="button" role="tab" aria-selected={os === k} size="xs" variant={os === k ? 'secondary' : 'ghost'} onClick={() => setOs(k)}>
                {k === 'win' ? 'Windows' : 'macOS'}
              </Button>
            ))}
          </div>

          <ol className="flex list-decimal flex-col gap-2.5 pl-5 marker:text-muted-foreground">
            <li>
              <strong className="font-medium">Отключите VPN.</strong> Нужен обычный российский IP от провайдера.
            </li>
            <li className="flex flex-col gap-1.5">
              <span>
                {os === 'win' ? (
                  <>Откройте «Блокнот» от имени администратора и через него файл</>
                ) : (
                  <>Откройте Терминал и выполните</>
                )}
              </span>
              <Snippet value={os === 'win' ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : 'sudo nano /etc/hosts'} label="путь к hosts" />
            </li>
            <li className="flex flex-col gap-1.5">
              <span>Добавьте в конец файла строку и сохраните{os === 'mac' ? ' (Ctrl+O, Enter, Ctrl+X)' : ''}:</span>
              <Snippet value={HOSTS_LINE} label="строка для hosts" />
            </li>
            <li className="flex flex-col gap-1.5">
              <span>Сбросьте DNS-кэш:</span>
              {os === 'win' ? (
                <Snippet value="ipconfig /flushdns" label="команда сброса DNS" />
              ) : (
                <Snippet value="sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder" label="команда сброса DNS" />
              )}
            </li>
            <li>Полностью закройте браузер (весь процесс, не вкладку) и откройте заново.</li>
            <li className="flex flex-col gap-1.5">
              <span>
                Войдите на my.telegram.org по номеру, откройте «API development tools» и создайте приложение. Скопируйте <strong className="font-medium">App api_id</strong> и{' '}
                <strong className="font-medium">App api_hash</strong> в поля ниже.
              </span>
              <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'self-start')}>
                <ExternalLinkIcon data-icon="inline-start" />
                Открыть my.telegram.org
              </a>
            </li>
            <li className="flex flex-col gap-1.5">
              <span>
                <strong className="font-medium">Удалите строку из hosts.</strong> Иначе, когда Telegram сменит IP, сайт перестанет открываться.{' '}
                {os === 'win'
                  ? 'Откройте файл так же через «Блокнот» от администратора, удалите строку, сохраните и выполните ipconfig /flushdns.'
                  : 'Одной командой (удалит строку и сбросит кэш):'}
              </span>
              {os === 'mac' && (
                <Snippet
                  value="sudo sed -i '' '/my\.telegram\.org/d' /etc/hosts && sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder"
                  label="команда удаления строки"
                />
              )}
            </li>
          </ol>
        </div>
      )}
    </div>
  )
}
