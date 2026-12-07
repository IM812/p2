'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { EllipsisIcon, ExternalLinkIcon, MessagesSquareIcon, PauseIcon, PlayIcon, PlugZapIcon, ScrollTextIcon, SettingsIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { AccountView } from '@/lib/api/service'
import { pluralize } from '@/lib/format'

export async function setProcessing(account: AccountView, action: 'pause' | 'resume' | 'disconnect') {
  await api.setAccountProcessing(account.id, action)
  await revalidate('accounts', 'account', 'chats', 'chat', 'overview', 'events')
  toast.success(
    action === 'pause'
      ? `Обработка «${account.displayName}» приостановлена`
      : action === 'resume'
        ? `Обработка «${account.displayName}» возобновлена`
        : `Аккаунт «${account.displayName}» отключён`,
  )
}

export function DisconnectDialog({ account, open, onOpenChange }: { account: AccountView; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Отключить «${account.displayName}»?`}
      description="Аккаунт перестанет получать сообщения. Для повторного подключения потребуется авторизация по коду из Telegram."
      confirmLabel="Отключить аккаунт"
      destructive
      onConfirm={() => setProcessing(account, 'disconnect')}
    >
      <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        <li>Мониторинг остановится в {pluralize(account.activeChatsCount, ['чате', 'чатах', 'чатах'])}.</li>
        <li>Чаты, категории и созданные заявки сохранятся.</li>
      </ul>
    </ConfirmDialog>
  )
}

export function AccountActionsMenu({ account, showOpen = true }: { account: AccountView; showOpen?: boolean }) {
  const router = useRouter()
  const [confirm, setConfirm] = useState(false)
  const canPause = account.status === 'active' || account.status === 'error' || account.status === 'connecting'
  const canResume = account.status === 'paused' || account.status === 'error'

  async function run(action: 'pause' | 'resume') {
    try {
      await setProcessing(account, action)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Действия с аккаунтом «${account.displayName}»`} />}>
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuGroup>
            {showOpen && (
              <DropdownMenuItem onClick={() => router.push(`/accounts/${account.id}`)}>
                <ExternalLinkIcon />
                Открыть подробности
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => router.push(`/accounts/${account.id}?tab=chats`)}>
              <MessagesSquareIcon />
              Подключённые чаты
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push(`/accounts/${account.id}?tab=events`)}>
              <ScrollTextIcon />
              Журнал событий
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push(`/accounts/${account.id}?tab=settings`)}>
              <SettingsIcon />
              Изменить настройки
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            {canPause && (
              <DropdownMenuItem onClick={() => run('pause')}>
                <PauseIcon />
                Приостановить обработку
              </DropdownMenuItem>
            )}
            {canResume && (
              <DropdownMenuItem onClick={() => run('resume')}>
                <PlayIcon />
                Возобновить обработку
              </DropdownMenuItem>
            )}
            {account.status !== 'disconnected' && (
              <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
                <PlugZapIcon />
                Отключить аккаунт
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DisconnectDialog account={account} open={confirm} onOpenChange={setConfirm} />
    </>
  )
}

export function AccountLink({ account }: { account: Pick<AccountView, 'id' | 'displayName'> }) {
  return (
    <Link href={`/accounts/${account.id}`} className="font-medium hover:underline">
      {account.displayName}
    </Link>
  )
}
