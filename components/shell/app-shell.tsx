'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { PanelLeftCloseIcon, PanelLeftOpenIcon, RadarIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { errorMessage, useServerlessCycle, useSettings, useSystemStatus } from '@/lib/api/hooks'
import { SECTION_LABELS, sectionForPath } from '@/lib/permissions'
import { useAccess } from '@/lib/use-access'
import { cn } from '@/lib/utils'
import { NAV_GROUPS, isActive } from './nav-config'
import { NoAccess } from './no-access'
import { Topbar } from './topbar'

function Brand({ collapsed }: { collapsed?: boolean }) {
  const { data: settings } = useSettings()
  return (
    <Link
      href="/"
      className="flex min-w-0 items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground shadow-sm">
        <RadarIcon aria-hidden className="size-4" />
      </span>
      {!collapsed && (
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-[13px] font-semibold text-sidebar-accent-foreground">Parser Control Center</span>
          <span className="truncate text-[11px] text-sidebar-muted">{settings?.workspaceName ?? 'Рабочее пространство'}</span>
        </span>
      )}
    </Link>
  )
}

function NavList({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname()
  const { can } = useAccess()
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => can(sectionForPath(i.href))) })).filter((g) => g.items.length > 0)
  return (
    <nav aria-label="Основная навигация" className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5">
          {collapsed ? (
            <span className="sr-only">{group.label}</span>
          ) : (
            <span className="px-2.5 pb-1.5 text-[10.5px] font-semibold tracking-[0.08em] text-sidebar-muted uppercase">
              {group.label}
            </span>
          )}
          {group.items.map((item) => {
            const active = isActive(pathname, item.href, item.also)
            const link = (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
                  active && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
                  collapsed && 'justify-center px-0',
                )}
              >
                {active && !collapsed && (
                  <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-sidebar-primary" />
                )}
                <item.icon
                  aria-hidden
                  className={cn('size-4 shrink-0', active ? 'text-sidebar-primary' : 'text-sidebar-muted')}
                />
                {collapsed ? <span className="sr-only">{item.label}</span> : <span className="truncate">{item.label}</span>}
              </Link>
            )
            return collapsed ? (
              <Tooltip key={item.href}>
                <TooltipTrigger render={link} />
                <TooltipContent side="right">{item.label}</TooltipContent>
              </Tooltip>
            ) : (
              link
            )
          })}
        </div>
      ))}
    </nav>
  )
}

function ModeCard() {
  const { data, error } = useSystemStatus()
  const vps = data?.workers.find((w) => w.mode === 'vps' && w.online)
  const { data: cycle, error: cycleError, isValidating } = useServerlessCycle(!!data && !vps)
  const serverless = data?.workers.find((w) => w.mode === 'serverless' && w.online)
  const worker = vps ?? serverless
  const tone = error ? 'bg-destructive' : !data ? 'bg-sidebar-muted' : worker || cycle ? 'bg-success' : 'bg-warning'
  const title = error
    ? 'Сервер не настроен'
    : !data
      ? 'Проверка подключения…'
      : vps
        ? 'Worker (VPS) онлайн'
        : isValidating
          ? 'Цикл обработки…'
          : 'Режим Vercel'
  const text = error
    ? errorMessage(error)
    : !data
      ? 'Запрос состояния Backend API.'
      : vps
        ? `${vps.connectedAccounts} акк. подключено · ${vps.monitoredChats} чатов слушаем · в очереди ${data.queue.pending}`
        : cycleError
          ? `Цикл не выполнен: ${errorMessage(cycleError)}`
          : cycle?.mode === 'scheduled'
            ? `Обработку ведёт cron · в очереди ${data.queue.pending}`
            : cycle?.mode === 'serverless'
              ? `Проверка каждые 30 с, пока панель открыта · ${cycle.accounts ?? 0} акк. · новых ${cycle.stored ?? 0} · обработано ${cycle.processed ?? 0} · отправлено ${cycle.delivered ?? 0}`
              : 'Обработка выполняется циклами на Vercel, пока открыта панель или по cron.'
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-sidebar-border bg-sidebar-accent/50 p-3">
      <span className="flex items-center gap-2 text-xs font-medium text-sidebar-accent-foreground">
        <span aria-hidden className={cn('size-1.5 rounded-full', tone)} />
        {title}
      </span>
      <span className="line-clamp-4 text-[11px] leading-snug text-sidebar-muted text-pretty">{text}</span>
    </div>
  )
}

/** Keeps serverless cycles running even when the sidebar card is hidden (collapsed menu, mobile). */
function CycleDriver() {
  const { data } = useSystemStatus()
  useServerlessCycle(!!data && !data.workers.some((w) => w.mode === 'vps' && w.online))
  return null
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const pathname = usePathname()
  const { can } = useAccess()
  const section = sectionForPath(pathname)
  const allowed = can(section)

  return (
    <div className="flex min-h-svh">
      <CycleDriver />
      <aside
        className={cn(
          'sticky top-0 hidden h-svh shrink-0 flex-col border-r border-sidebar-border bg-sidebar/90 text-sidebar-foreground backdrop-blur-xl transition-[width] duration-150 lg:flex',
          collapsed ? 'w-16' : 'w-64',
        )}
      >
        <div className={cn('flex h-14 items-center px-4', collapsed && 'justify-center px-0')}>
          <Brand collapsed={collapsed} />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-3">
          <NavList collapsed={collapsed} />
        </div>
        <div className={cn('flex flex-col gap-2 p-3', collapsed && 'items-center')}>
          {!collapsed && <ModeCard />}
          <Button
            variant="ghost"
            size={collapsed ? 'icon-sm' : 'sm'}
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Развернуть меню' : 'Свернуть меню'}
            className={cn(
              'text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              !collapsed && 'w-full justify-start',
            )}
          >
            {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon data-icon="inline-start" />}
            {!collapsed && 'Свернуть'}
          </Button>
        </div>
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="w-72 gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground">
          <SheetHeader className="h-14 justify-center px-4 py-0">
            <SheetTitle className="sr-only">Навигация</SheetTitle>
            <SheetDescription className="sr-only">Разделы приложения</SheetDescription>
            <Brand />
          </SheetHeader>
          <div className="flex flex-1 flex-col justify-between gap-4 overflow-y-auto px-3 py-3">
            <NavList onNavigate={() => setMobileOpen(false)} />
            <ModeCard />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onOpenMenu={() => setMobileOpen(true)} />
        <main id="main" className="flex min-w-0 flex-1 flex-col">
          {allowed ? children : <NoAccess section={section ? SECTION_LABELS[section] : undefined} />}
        </main>
      </div>
    </div>
  )
}
