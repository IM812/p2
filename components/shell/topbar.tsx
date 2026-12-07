'use client'

import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { BellIcon, CheckCheckIcon, ListChecksIcon, LogOutIcon, MenuIcon, RadarIcon, ServerOffIcon, SettingsIcon, ShieldIcon, UsersRoundIcon } from 'lucide-react'
import { ChangePasswordDialog } from '@/components/auth/change-password-dialog'
import { useAccess } from '@/lib/use-access'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { StatusDot } from '@/components/shared/status-badge'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useAccounts, useEvents, useSettings, useSystemStatus } from '@/lib/api/hooks'
import { pluralize } from '@/lib/format'
import { cn } from '@/lib/utils'
import { humanizeError } from "@/lib/error-explain"

function SystemStatus() {
  const { data: accounts } = useAccounts()
  if (!accounts) return <Skeleton className="h-7 w-44" />
  const failing = accounts.filter((a) => a.status === 'error' || a.status === 'auth_required')
  const active = accounts.filter((a) => a.status === 'active').length
  const ok = failing.length === 0
  return (
    <Link
      href={ok ? '/accounts' : '/accounts?status=problems'}
      className={cn(
        'flex h-7 items-center gap-2 rounded-md border px-2 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
        !ok && 'border-destructive/25 bg-danger-soft text-destructive hover:bg-danger-soft/70',
      )}
    >
      <StatusDot tone={ok ? 'success' : 'danger'} />
      <span className="hidden sm:inline">
        {ok ? `Работает: ${active} из ${accounts.length} аккаунтов` : `Требуют внимания: ${pluralize(failing.length, ['аккаунт', 'аккаунта', 'аккаунтов'])}`}
      </span>
      <span className="sm:hidden">{ok ? 'Норма' : failing.length}</span>
    </Link>
  )
}

function WorkerBadge() {
  const { data, error } = useSystemStatus()
  if (!data && !error) return null
  const online = !!data?.workers.some((w) => w.online)
  if (online) return null
  const text = error ? errorMessage(error) : 'Telegram Worker не отвечает: сообщения не принимаются и не обрабатываются.'
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            href="/system"
            className="flex h-7 items-center gap-1.5 rounded-md border border-destructive/25 bg-danger-soft px-2 text-xs font-medium text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        <ServerOffIcon aria-hidden className="size-3.5" />
        <span className="hidden sm:inline">{error ? 'Сервер не настроен' : 'Worker офлайн'}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{text}</TooltipContent>
    </Tooltip>
  )
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : name.trim().slice(0, 2)).toUpperCase()
}

async function logout() {
  await fetch('/api/auth', { method: 'DELETE' }).catch(() => {})
  window.location.href = '/login'
}

function Notifications() {
  const { data: settings } = useSettings()
  const { data } = useEvents(settings ? { level: 'error', period: 'today', since: settings.errorsReadAt, pageSize: 6 } : null)
  const [busy, setBusy] = useState(false)
  const count = data?.total ?? 0

  async function markAllRead() {
    setBusy(true)
    try {
      await api.markErrorsRead()
      await revalidate('settings', 'events')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={`Уведомления: ${count} ошибок за сегодня`} className="relative" />}
      >
        <BellIcon />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white tabular">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-0 p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">
            Новые ошибки <span className="ml-1 text-xs font-normal text-muted-foreground tabular">{count}</span>
          </span>
          <Button variant="ghost" size="xs" disabled={busy || count === 0} onClick={() => void markAllRead()}>
            <CheckCheckIcon />
            Прочитать все
          </Button>
        </div>
        {data && data.items.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">Новых ошибок нет.</p>
        ) : (
          <ul className="max-h-80 divide-y overflow-y-auto">
            {data?.items.map((e) => (
              <li key={e.id}>
                <Link href={`/events?event=${e.id}&level=error`} className="flex flex-col gap-0.5 px-3 py-2 text-sm hover:bg-muted">
                  <span className="line-clamp-2">{humanizeError(e.summary)}</span>
                  <span className="text-xs text-muted-foreground">
                    {e.accountName ?? 'Система'} · <RelativeTime iso={e.at} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="border-t p-1">
          <Button variant="ghost" size="sm" className="w-full" render={<Link href="/events?level=error" />} nativeButton={false}>
            Открыть журнал ошибок
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function Topbar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const { me, can } = useAccess()
  const [passwordOpen, setPasswordOpen] = useState(false)
  return (
    <div className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-white/60 bg-white/45 px-3 backdrop-blur-xl backdrop-saturate-150 md:px-4">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-card focus:px-2 focus:py-1">
        Перейти к содержимому
      </a>
      <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onOpenMenu} aria-label="Открыть меню">
        <MenuIcon />
      </Button>
      <Link href="/" className="flex items-center gap-2 lg:hidden">
        <span className="flex size-6 items-center justify-center rounded bg-primary text-primary-foreground">
          <RadarIcon aria-hidden className="size-3.5" />
        </span>
        <span className="hidden text-[13px] font-semibold min-[420px]:inline">Parser Control Center</span>
      </Link>

      <div className="ml-auto flex items-center gap-1.5">
        <WorkerBadge />
        <SystemStatus />
        <Notifications />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="sm" className="gap-2 px-1.5" aria-label="Профиль пользователя" />}
          >
            <span className="flex size-6 items-center justify-center rounded-full bg-secondary text-[11px] font-semibold text-secondary-foreground ring-1 ring-border">
              {initials(me?.name ?? 'Администратор')}
            </span>
            <span className="hidden text-[13px] md:inline">{me?.name ?? 'Администратор'}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex flex-col">
                <span className="text-sm text-foreground">{me?.name ?? 'Администратор'}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {me ? `${me.login}${me.isOwner ? ' · владелец' : ''}` : 'Вход по паролю администратора'}
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {can('settings') && (
                <DropdownMenuItem render={<Link href="/settings" />}>
                  <SettingsIcon />
                  Настройки
                </DropdownMenuItem>
              )}
              {can('admins') && (
                <DropdownMenuItem render={<Link href="/admins" />}>
                  <UsersRoundIcon />
                  Администраторы и журнал
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => setPasswordOpen(true)}>
                <ShieldIcon />
                Сменить пароль
              </DropdownMenuItem>
              {me?.prefs.hideSetup && (
                <DropdownMenuItem
                  onClick={() =>
                    api
                      .setMyPref('hideSetup', false)
                      .then(() => revalidate('me'))
                      .catch((e) => toast.error(errorMessage(e)))
                  }
                >
                  <ListChecksIcon />
                  Показать чек-лист запуска
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => void logout()}>
                <LogOutIcon />
                Выйти
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
      </div>
    </div>
  )
}
