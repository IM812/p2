'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { CircleAlertIcon, FolderIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useAccounts, useNeurocomment } from '@/lib/api/hooks'
import type { NeurocommentView } from '@/lib/neurocomment'
import type { AccountView } from '@/lib/api/service'
import { cn } from '@/lib/utils'
import { CampaignProvider, campaignBase } from './campaign-context'

const TABS = [
  { path: '', label: 'Обзор' },
  { path: '/queue', label: 'Очередь' },
  { path: '/settings', label: 'Настройки' },
  { path: '/sources', label: 'Источники' },
  { path: '/analytics', label: 'Аналитика' },
]

/** Reasons an enabled project still can't comment; shown on the project pages and in the category tab. */
export function campaignProblems(data: NeurocommentView, accounts: AccountView[] | undefined) {
  const selected = new Set(data.accountIds)
  const activeSelected = accounts?.filter((a) => selected.has(a.id) && a.status === 'active').length ?? 0
  const activeChannels = data.channels.filter((c) => c.enabled && !c.pausedAt).length
  return [
    ...(data.aiProblem ? [data.aiProblem] : []),
    ...(data.accountIds.length === 0
      ? ['Не выбраны аккаунты, от имени которых публикуются комментарии.']
      : activeSelected === 0 && accounts
        ? ['Ни один из выбранных аккаунтов сейчас не активен.']
        : []),
    ...(data.channels.length === 0
      ? ['Не добавлены каналы-источники.']
      : activeChannels === 0
        ? ['Все каналы выключены или стоят на паузе.']
        : []),
  ]
}

export function CampaignProblems({ data, accounts }: { data: NeurocommentView; accounts: AccountView[] | undefined }) {
  const problems = campaignProblems(data, accounts)
  if (!data.settings.enabled || problems.length === 0) return null
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertTitle>Нейрокомментинг включён, но не может работать</AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-0.5">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  )
}

export function CampaignSwitch({ data }: { data: NeurocommentView | undefined }) {
  const [toggling, setToggling] = useState(false)
  const enabled = data?.settings.enabled ?? false

  async function toggle(next: boolean) {
    if (!data) return
    setToggling(true)
    try {
      await api.updateNeurocomment(data.campaign.id, { enabled: next })
      await revalidate('neurocomment', 'neurocomment-campaigns', 'neurocomment-stats')
      toast.success(next ? 'Нейрокомментинг включён' : 'Нейрокомментинг выключен')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setToggling(false)
    }
  }

  return (
    <label className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2">
      <span className="flex flex-col">
        <span className="text-sm font-medium">Обработка</span>
        <span className="text-xs text-muted-foreground">{enabled ? 'Посты обрабатываются' : 'Новые посты не обрабатываются'}</span>
      </span>
      {data ? <Switch checked={enabled} disabled={toggling} onCheckedChange={toggle} aria-label="Включить нейрокомментинг проекта" /> : <Skeleton className="h-5 w-9 rounded-full" />}
    </label>
  )
}

export function NeurocommentShell({ campaignId, children }: { campaignId: string; children: React.ReactNode }) {
  const pathname = usePathname()
  const base = campaignBase(campaignId)
  const { data, error, mutate } = useNeurocomment(campaignId)
  const { data: accounts } = useAccounts()

  if (error && !data) {
    return (
      <PageBody>
        <ErrorState error={error} onRetry={() => mutate()} title="Проект не загружен" />
        <Button variant="outline" className="self-start" render={<Link href="/neurocommenting" />} nativeButton={false}>
          К списку проектов
        </Button>
      </PageBody>
    )
  }

  const activeTab = [...TABS].reverse().find((t) => (t.path === '' ? pathname === base : pathname.startsWith(`${base}${t.path}`)))?.path

  return (
    <CampaignProvider id={campaignId}>
      <PageHeader
        crumbs={[{ label: 'Нейрокомментинг', href: '/neurocommenting' }, { label: data?.campaign.name ?? '…' }]}
        title={data ? data.campaign.name : <Skeleton className="h-6 w-56" />}
        meta={
          data && (
            <>
              <StatusBadge meta={data.settings.enabled ? { label: 'Работает', tone: 'success' } : { label: 'Остановлен', tone: 'neutral' }} />
              <StatusBadge meta={data.settings.mode === 'auto' ? { label: 'Автоматический режим', tone: 'accent' } : { label: 'Режим модерации', tone: 'info' }} />
            </>
          )
        }
        description={
          data?.campaign.categoryId ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <FolderIcon aria-hidden className="size-3.5" />
              Работает для категории{' '}
              <Link href={`/categories/${data.campaign.categoryId}?tab=neurocommenting`} className="text-primary hover:underline">
                {data.campaign.categoryName}
              </Link>
            </span>
          ) : (
            'Находит новые посты в каналах проекта, оценивает их релевантность, пишет и проверяет комментарии, а затем публикует одобренные.'
          )
        }
        actions={<CampaignSwitch data={data} />}
      />
      <nav aria-label="Разделы проекта" className="overflow-x-auto border-b bg-card px-4 md:px-6">
        <ul className="flex gap-1">
          {TABS.map((t) => {
            const active = t.path === activeTab
            return (
              <li key={t.path}>
                <Link
                  href={`${base}${t.path}`}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'relative flex h-10 items-center px-2.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground',
                    active && 'font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary',
                  )}
                >
                  {t.label}
                  {t.path === '/queue' && (data?.stats.awaitingApproval ?? 0) > 0 && (
                    <span className="ml-1.5 rounded-sm bg-warning-soft px-1 text-xs font-medium tabular-nums text-warning">{data?.stats.awaitingApproval}</span>
                  )}
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>
      {data && campaignProblems(data, accounts).length > 0 && data.settings.enabled && (
        <div className="px-4 pt-4 md:px-6">
          <CampaignProblems data={data} accounts={accounts} />
        </div>
      )}
      {children}
    </CampaignProvider>
  )
}
