'use client'

import { useState } from 'react'
import Link from 'next/link'
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  InboxIcon,
  MessagesSquareIcon,
  NetworkIcon,
  TriangleAlertIcon,
  UserRoundCogIcon,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ActivityChart } from '@/components/shared/activity-chart'
import { IconTile } from '@/components/system/flow'
import { ProcessingPipeline } from '@/components/system/processing-pipeline'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { PeriodToggle } from '@/components/shared/period-toggle'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge, StatusDot } from '@/components/shared/status-badge'
import { useOverview } from '@/lib/api/hooks'
import { AiCostByCategory } from './ai-cost-by-category'
import { AiUsageSection } from './ai-usage-section'
import { HeroCard, OverviewGreeting, TodayCard } from './overview-hero'
import { SetupChecklist } from './setup-checklist'
import type { Overview } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'
import { accountStatusMeta, destinationMeta, eventLevelMeta, periodLabel, type Tone } from '@/lib/labels'
import type { Period } from '@/lib/types'
import { cn } from '@/lib/utils'
import { humanizeError } from "@/lib/error-explain"

function Sparkline({ values, className }: { values: number[]; className?: string }) {
  if (values.length < 2) return null
  const max = Math.max(...values, 1)
  const w = 100
  const h = 32
  const points = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn('h-8 w-24', className)} aria-hidden>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function KpiCard({
  icon,
  tone,
  label,
  value,
  sub,
  href,
  danger,
  trend,
  featured,
}: {
  icon: LucideIcon
  tone: Tone
  label: string
  value: React.ReactNode
  sub?: React.ReactNode
  href: string
  danger?: boolean
  trend?: number[]
  featured?: boolean
}) {
  const Icon = icon
  return (
    <Link
      href={href}
      className={cn(
        'group relative flex min-w-0 flex-col gap-4 overflow-hidden rounded-3xl border p-4 outline-none transition-transform hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-ring sm:p-5',
        featured
          ? 'border-white/30 bg-gradient-to-br from-[oklch(0.6_0.11_188)] to-[oklch(0.45_0.09_225)] text-white shadow-[0_16px_40px_-18px_oklch(0.45_0.1_200/0.8)]'
          : 'glass',
      )}
    >
      <span className="flex items-center justify-between gap-2">
        {featured ? (
          <span className="flex size-9 items-center justify-center rounded-full bg-white/20">
            <Icon aria-hidden className="size-4" />
          </span>
        ) : (
          <IconTile icon={icon} tone={tone} className="size-9 rounded-full" />
        )}
        {trend ? (
          <Sparkline values={trend} className={cn('shrink-0', featured ? 'text-white' : danger ? 'text-destructive' : 'text-primary')} />
        ) : (
          <ArrowUpRightIcon
            aria-hidden
            className={cn('size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100', featured ? 'text-white/80' : 'text-muted-foreground')}
          />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cn('text-2xl font-semibold tracking-tight tabular sm:text-3xl', danger && 'text-destructive')}>{value}</span>
          <span className="line-clamp-2 text-[13px] font-medium sm:truncate">{label}</span>
          {sub && (
            <span className={cn('line-clamp-2 text-xs tabular sm:truncate', featured ? 'text-white/75' : 'text-muted-foreground')}>{sub}</span>
          )}
        </span>
      </span>
    </Link>
  )
}

function KpiGrid({ data, period }: { data: Overview | undefined; period: Period }) {
  if (!data) {
    return (
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[148px] rounded-3xl" />
        ))}
      </div>
    )
  }
  const { infra, funnel, series } = data
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <KpiCard
        icon={UserRoundCogIcon}
        tone="info"
        label="Активные аккаунты"
        value={`${infra.activeAccounts} / ${infra.accounts}`}
        sub={`${formatNumber(infra.activeCategories)} из ${infra.categories} категорий активны`}
        href="/accounts"
      />
      <KpiCard
        icon={MessagesSquareIcon}
        tone="neutral"
        label="Входящие сообщения"
        value={formatNumber(funnel.received)}
        sub={`${formatNumber(infra.activeChats)} чатов в мониторинге`}
        href="/chats"
        trend={series.map((p) => p.received)}
      />
      <KpiCard
        icon={InboxIcon}
        tone="success"
        label={`Заявки · ${periodLabel[period].toLowerCase()}`}
        value={formatNumber(funnel.applications)}
        sub={`${formatPercent(funnel.applications, funnel.received)} конверсия`}
        href="/applications"
        trend={series.map((p) => p.applications)}
        featured
      />
      <KpiCard
        icon={TriangleAlertIcon}
        tone={funnel.errors > 0 ? 'danger' : 'neutral'}
        label="Ошибки обработки"
        value={formatNumber(funnel.errors)}
        sub={funnel.errors > 0 ? 'Открыть журнал' : 'Всё в порядке'}
        href="/events?level=error"
        danger={funnel.errors > 0}
      />
    </div>
  )
}

function CategoriesSection({ data, period }: { data: Overview | undefined; period: Period }) {
  const max = data?.byCategory[0]?.received || 1
  return (
    <Section title="Сообщения по категориям" description={`${periodLabel[period]} · входящие и заявки`}>
      <ul className="flex flex-col gap-4 p-4">
        {!data && Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
        {data?.byCategory.map((c) => (
          <li key={c.categoryId}>
            <Link
              href={`/categories/${c.categoryId}`}
              className="flex flex-col gap-1.5 rounded-sm outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-baseline justify-between gap-2 text-[13px]">
                <span className="truncate font-medium">{c.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular">
                  {formatNumber(c.received)} · <span className="font-medium text-foreground">{formatNumber(c.applications)} заявок</span>
                </span>
              </span>
              <span className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                <span className="h-full rounded-full bg-chart-4" style={{ width: `${(c.received / max) * 100}%` }}>
                  <span
                    className="block h-full rounded-full bg-primary"
                    style={{ width: `${c.received ? (c.applications / c.received) * 100 : 0}%` }}
                  />
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function OverviewView() {
  const [period, setPeriod] = useState<Period>('7d')
  const { data, error, mutate, isValidating } = useOverview(period)

  return (
    <>
      <PageHeader
        title={<OverviewGreeting />}
        description="Состояние аккаунтов и прохождение сообщений через фильтры и AI-проверки."
        actions={<PeriodToggle value={period} onChange={setPeriod} />}
      />
      <PageBody className={cn(isValidating && data && 'opacity-90')}>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}
        <SetupChecklist />
        <div className="grid gap-4 lg:grid-cols-3">
          <HeroCard data={data} period={period} />
          <TodayCard data={data} />
        </div>
        <KpiGrid data={data} period={period} />

        <Section
          title="Конвейер обработки"
          description="Путь сообщения от чата до заявки и конверсия на каждом этапе"
          bodyClassName="bg-muted/40 p-4"
          actions={
            <Button variant="ghost" size="sm" render={<Link href="/system" />} nativeButton={false}>
              <NetworkIcon data-icon="inline-start" />
              Схема системы
            </Button>
          }
        >
          <ProcessingPipeline data={data} />
        </Section>

        <AiUsageSection />
        <AiCostByCategory />

        <div className="grid gap-4 xl:grid-cols-3">
          <Section title="Входящие сообщения" description={period === 'today' ? 'По часам' : 'По дням'} className="xl:col-span-2" bodyClassName="p-3">
            <ActivityChart series={data?.series} />
          </Section>
          <CategoriesSection data={data} period={period} />
        </div>

        <div className="grid gap-4 xl:grid-cols-3">
          <Section
            title="Последние заявки"
            className="xl:col-span-2"
            actions={
              <Button variant="ghost" size="sm" render={<Link href="/applications" />} nativeButton={false}>
                Все заявки
                <ArrowRightIcon data-icon="inline-end" />
              </Button>
            }
          >
            <Table className="text-[13px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Сообщение</TableHead>
                  <TableHead className="hidden md:table-cell">Категория</TableHead>
                  <TableHead>Маршрут</TableHead>
                  <TableHead className="pr-4 text-right">Время</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!data && <TableSkeletonRows rows={6} cols={4} />}
                {data?.recentApplications.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4}>
                      <EmptyState icon={InboxIcon} title="Заявок пока нет" description="Заявки появятся, когда сообщения пройдут фильтрацию и обе AI-проверки." />
                    </TableCell>
                  </TableRow>
                )}
                {data?.recentApplications.map((v) => (
                  <TableRow key={v.message.id} className="cursor-pointer">
                    <TableCell className="max-w-0 pl-4">
                      <Link href={`/applications/${v.message.id}`} className="flex flex-col gap-0.5 outline-none focus-visible:underline">
                        <span className="truncate">{v.message.text}</span>
                        <span className="truncate text-xs text-muted-foreground">{v.chat.title}</span>
                      </Link>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">{v.category.name}</TableCell>
                    <TableCell>{v.message.result.ai2 ? destinationMeta[v.message.result.ai2.destination].label : '—'}</TableCell>
                    <TableCell className="pr-4 text-right text-muted-foreground">
                      <RelativeTime iso={v.message.receivedAt} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>

          <Section title="Состояние аккаунтов" actions={<Button variant="ghost" size="sm" render={<Link href="/accounts" />} nativeButton={false}>Все</Button>}>
            <ul className="divide-y">
              {!data && Array.from({ length: 5 }).map((_, i) => <li key={i} className="px-4 py-2.5"><Skeleton className="h-5 w-full" /></li>)}
              {data?.accounts.map((a) => (
                <li key={a.id}>
                  <Link href={`/accounts/${a.id}`} className="flex items-center justify-between gap-3 px-4 py-2 text-[13px] hover:bg-muted/60">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{a.displayName}</span>
                      <span className="text-xs text-muted-foreground tabular">
                        {a.activeChatsCount} из {a.chatsCount} чатов · <RelativeTime iso={a.lastActivityAt} />
                      </span>
                    </span>
                    <StatusBadge meta={accountStatusMeta[a.status]} />
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">

          <Section title="Последние ошибки" actions={<Button variant="ghost" size="sm" render={<Link href="/events?level=error" />} nativeButton={false}>Журнал</Button>}>
            <ul className="divide-y">
              {!data && Array.from({ length: 5 }).map((_, i) => <li key={i} className="px-4 py-2.5"><Skeleton className="h-5 w-full" /></li>)}
              {data?.recentErrors.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted-foreground">Ошибок за последнее время нет.</li>}
              {data?.recentErrors.map((e) => (
                <li key={e.id}>
                  <Link
                    href={`/events?level=error${e.accountId ? `&account=${e.accountId}` : ''}&event=${e.id}`}
                    className="flex flex-col gap-0.5 px-4 py-2 text-[13px] hover:bg-muted/60"
                  >
                    <span className="flex items-start gap-2">
                      <StatusDot tone="danger" className="mt-1.5" />
                      <span className="line-clamp-2">{humanizeError(e.summary)}</span>
                    </span>
                    <span className="pl-3.5 text-xs text-muted-foreground">
                      {e.accountName ?? 'Система'}
                      {e.chatTitle ? ` · ${e.chatTitle}` : ''} · <RelativeTime iso={e.at} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="События системы" actions={<Button variant="ghost" size="sm" render={<Link href="/events" />} nativeButton={false}>Журнал</Button>}>
            <ul className="divide-y">
              {!data && Array.from({ length: 5 }).map((_, i) => <li key={i} className="px-4 py-2.5"><Skeleton className="h-5 w-full" /></li>)}
              {data?.recentEvents.map((e) => (
                <li key={e.id}>
                  <Link href={`/events?event=${e.id}`} className="flex flex-col gap-0.5 px-4 py-2 text-[13px] hover:bg-muted/60">
                    <span className="flex items-start gap-2">
                      <StatusDot tone={eventLevelMeta[e.level].tone} className="mt-1.5" />
                      <span className="line-clamp-2">{humanizeError(e.summary)}</span>
                    </span>
                    <span className="pl-3.5 text-xs text-muted-foreground">
                      {e.accountName ?? e.categoryName ?? 'Система'} · <RelativeTime iso={e.at} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </PageBody>
    </>
  )
}
