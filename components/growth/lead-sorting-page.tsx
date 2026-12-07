'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BanIcon, DatabaseIcon, HandshakeIcon, HourglassIcon, PhoneIcon, ShoppingCartIcon, StoreIcon, UserSearchIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ErrorState, EmptyState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { Skeleton } from '@/components/ui/skeleton'
import { api, errorMessage, useCategories, useLeadPairs, useLeadStats, useSortedLeads } from '@/lib/api/hooks'
import type { LeadPair, LeadTag, SortedLead } from '@/lib/api/growth'
import { formatNumber } from '@/lib/format'
import { useSyncUrl } from '@/lib/url-state'
import { cn } from '@/lib/utils'
import { Pill } from './labels'

type View = LeadTag | 'all' | 'pairs'

const TILES: { view: View; label: string; icon: React.ComponentType<{ className?: string }>; key: keyof import('@/lib/api/growth').LeadSortingStats }[] = [
  { view: 'buy', label: 'Хотят купить', icon: ShoppingCartIcon, key: 'buy' },
  { view: 'call', label: 'Просят звонок', icon: PhoneIcon, key: 'call' },
  { view: 'irrelevant', label: 'Неактуально', icon: BanIcon, key: 'irrelevant' },
  { view: 'buyer', label: 'Покупатели', icon: UserSearchIcon, key: 'buyer' },
  { view: 'seller', label: 'Продавцы', icon: StoreIcon, key: 'seller' },
  { view: 'base', label: 'Найдены в базе', icon: DatabaseIcon, key: 'base' },
  { view: 'pairs', label: 'Пары', icon: HandshakeIcon, key: 'pairs' },
  { view: 'pending', label: 'Ждут анализа', icon: HourglassIcon, key: 'pending' },
]

export function LeadSortingPage({ initialCategoryId }: { initialCategoryId?: string }) {
  const [categoryId, setCategoryId] = useState<string | undefined>(initialCategoryId)
  const [view, setView] = useState<View>('buy')
  const { data: categories } = useCategories()
  const { data: stats, error } = useLeadStats(categoryId)
  useSyncUrl({ category: categoryId })

  return (
    <>
      <PageHeader
        title="Сортировка лидов"
        description="AI размечает заявки: хочет купить, просит звонок, неактуально, продавец или покупатель — и находит пары."
        actions={
          <FilterSelect
            label="Категория"
            value={categoryId}
            onChange={setCategoryId}
            options={(categories ?? []).map((c) => ({ value: c.id, label: c.name }))}
            allLabel="Все категории"
          />
        }
      />
      <PageBody>
        {error ? (
          <ErrorState error={error} />
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
            {TILES.map((t) => (
              <li key={t.view}>
                <button
                  type="button"
                  onClick={() => setView(t.view)}
                  aria-pressed={view === t.view}
                  className={cn(
                    'glass flex w-full flex-col gap-1 rounded-xl border p-3 text-left transition-colors hover:border-primary/40',
                    view === t.view && 'border-primary/60 bg-primary/5',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <t.icon className="size-3.5" />
                    {t.label}
                  </span>
                  {stats ? <span className="text-xl font-semibold tabular-nums">{formatNumber(stats[t.key])}</span> : <Skeleton className="h-7 w-12" />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {stats && stats.analyzed === 0 && stats.pending === 0 ? (
          <Section>
            <EmptyState
              icon={HourglassIcon}
              title="Сортировка ещё не включена"
              description="Откройте категорию → вкладка «Сортировка лидов» и включите AI-анализ. Новые заявки начнут получать метки."
              action={
                <Button variant="outline" size="sm" render={<Link href="/categories" />} nativeButton={false}>
                  К категориям
                </Button>
              }
            />
          </Section>
        ) : view === 'pairs' ? (
          <PairsList categoryId={categoryId} />
        ) : (
          <LeadList categoryId={categoryId} tag={view === 'all' ? undefined : view} />
        )}
      </PageBody>
    </>
  )
}

function LeadTags({ lead }: { lead: SortedLead }) {
  const a = lead.analysis
  return (
    <div className="flex flex-wrap gap-1">
      {a?.wantsToBuy && <Pill className="bg-chart-2/15 text-chart-2">Хочет купить</Pill>}
      {a?.wantsCall && <Pill className="bg-primary/10 text-primary">Звонок</Pill>}
      {a?.irrelevant && <Pill className="bg-muted text-muted-foreground">Неактуально</Pill>}
      {a?.side === 'buyer' && <Pill className="bg-accent text-accent-foreground">Покупатель</Pill>}
      {a?.side === 'seller' && <Pill className="bg-accent text-accent-foreground">Продавец</Pill>}
      {a && <Pill className="bg-muted text-muted-foreground tabular-nums">Релевантность {Math.round(a.relevance)}</Pill>}
      {lead.baseHit && <Pill className="bg-warning/15 text-foreground">База: {lead.baseHit}</Pill>}
      {lead.analysisError && <Pill className="bg-destructive/10 text-destructive">Ошибка анализа</Pill>}
    </div>
  )
}

function LeadList({ categoryId, tag }: { categoryId?: string; tag?: LeadTag }) {
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useSortedLeads({ categoryId, tag, page })
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section bodyClassName="p-0">
      {isLoading && !data ? (
        <div className="flex flex-col gap-2 p-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <p className="p-8 text-center text-sm text-muted-foreground">Заявок с такой меткой пока нет</p>
      ) : (
        <ul className="divide-y">
          {data.items.map((l) => (
            <li key={l.applicationId} className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-medium">{l.authorName || 'Без имени'}</span>
                  {l.authorUsername && (
                    <a href={`https://t.me/${l.authorUsername}`} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                      @{l.authorUsername}
                    </a>
                  )}
                  <span className="text-muted-foreground">
                    {l.chatTitle}
                    {l.categoryName ? ` · ${l.categoryName}` : ''}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  <RelativeTime iso={l.createdAt} />
                </span>
              </div>
              <p className="line-clamp-3 text-sm text-pretty whitespace-pre-line">{l.text}</p>
              <LeadTags lead={l} />
              {l.analysis?.reason && <p className="text-xs text-muted-foreground">{l.analysis.reason}</p>}
              {l.analysisError && <p className="text-xs text-destructive">{l.analysisError}</p>}
              <Link href={`/applications/${l.messageId}`} className="self-start text-xs font-medium text-primary hover:underline">
                Открыть заявку
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize && <TablePagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
    </Section>
  )
}

function PairSide({ title, side }: { title: string; side: LeadPair['buyer'] }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg border p-3">
      <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</span>
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium">{side.authorName || 'Без имени'}</span>
        {side.authorUsername && (
          <a href={`https://t.me/${side.authorUsername}`} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            @{side.authorUsername}
          </a>
        )}
        <span className="text-xs text-muted-foreground">{side.chatTitle}</span>
      </div>
      <p className="line-clamp-4 text-sm text-pretty whitespace-pre-line">{side.text}</p>
    </div>
  )
}

function PairsList({ categoryId }: { categoryId?: string }) {
  const [status, setStatus] = useState<LeadPair['status'] | undefined>('new')
  const [page, setPage] = useState(1)
  const { data, error, mutate } = useLeadPairs({ categoryId, status, page })
  async function mark(id: string, s: LeadPair['status']) {
    try {
      await api.setLeadPairStatus(id, s)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section bodyClassName="p-0">
      <Toolbar>
        <Tabs value={status ?? 'all'} onValueChange={(v) => (setStatus(v === 'all' ? undefined : (v as LeadPair['status'])), setPage(1))}>
          <TabsList>
            <TabsTrigger value="new">Новые</TabsTrigger>
            <TabsTrigger value="contacted">Связались</TabsTrigger>
            <TabsTrigger value="dismissed">Скрытые</TabsTrigger>
            <TabsTrigger value="all">Все</TabsTrigger>
          </TabsList>
        </Tabs>
      </Toolbar>
      {!data ? (
        <Skeleton className="m-4 h-32" />
      ) : !data.items.length ? (
        <p className="p-8 text-center text-sm text-pretty text-muted-foreground">
          Пар пока нет. Включите «Определять сторону автора» и «Искать пары» в настройках сортировки категории.
        </p>
      ) : (
        <ul className="divide-y">
          {data.items.map((p) => (
            <li key={p.id} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-2">
                  <Pill className="bg-primary/10 text-primary tabular-nums">Сходство {p.score}%</Pill>
                  {p.categoryName && <span className="text-muted-foreground">{p.categoryName}</span>}
                  <span className="text-xs text-muted-foreground">
                    <RelativeTime iso={p.createdAt} />
                  </span>
                </span>
                <span className="flex gap-1">
                  {p.status !== 'contacted' && (
                    <Button size="sm" variant="outline" onClick={() => mark(p.id, 'contacted')}>
                      Связались
                    </Button>
                  )}
                  {p.status !== 'dismissed' && (
                    <Button size="sm" variant="ghost" onClick={() => mark(p.id, 'dismissed')}>
                      Скрыть
                    </Button>
                  )}
                  {p.status !== 'new' && (
                    <Button size="sm" variant="ghost" onClick={() => mark(p.id, 'new')}>
                      Вернуть
                    </Button>
                  )}
                </span>
              </div>
              <div className="flex flex-col gap-2 md:flex-row">
                <PairSide title="Покупатель" side={p.buyer} />
                <PairSide title="Продавец" side={p.seller} />
              </div>
              {p.reason && <p className="text-xs text-muted-foreground">{p.reason}</p>}
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize && <TablePagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
    </Section>
  )
}
