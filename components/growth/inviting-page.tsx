'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowUpRightIcon, FolderKanbanIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CategoryInviteTab, InviteLog } from '@/components/categories/category-invite'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { StatusDot } from '@/components/shared/status-badge'
import { useCategories, useCategoryGrowth } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import { useSyncUrl } from '@/lib/url-state'
import { cn } from '@/lib/utils'

/** Invites across all categories: pick a category to configure it, or watch the shared queue. */
export function InvitingPage({ initialCategoryId, initialTab }: { initialCategoryId?: string; initialTab?: string }) {
  const { data: categories, error, mutate } = useCategories()
  const [tab, setTab] = useState(initialTab === 'queue' ? 'queue' : 'setup')
  const [picked, setPicked] = useState<string | undefined>(initialCategoryId)
  const selected = categories?.find((c) => c.id === picked) ?? categories?.[0]
  useSyncUrl({ tab: tab === 'setup' ? undefined : tab, category: selected?.id })

  return (
    <>
      <PageHeader
        title="Инвайтинг"
        description="Даёте ссылку на свой чат, группу или канал — аккаунты приглашают туда людей, которые проявили интерес к теме категории в других чатах. Кого считать заинтересованным, решают ключевые слова и AI-проверка категории."
      />
      <PageBody>
        <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
          <TabsList variant="line" className="border-b">
            <TabsTrigger value="setup" className="px-2.5 text-[13px]">
              Настройка по категориям
            </TabsTrigger>
            <TabsTrigger value="queue" className="px-2.5 text-[13px]">
              Общая очередь
            </TabsTrigger>
          </TabsList>

          <TabsContent value="setup" className="flex flex-col gap-4">
            {error && !categories ? (
              <ErrorState error={error} onRetry={() => mutate()} />
            ) : !categories ? (
              <Skeleton className="h-24 w-full rounded-xl" />
            ) : categories.length === 0 ? (
              <EmptyState
                icon={FolderKanbanIcon}
                title="Категорий пока нет"
                description="Инвайтинг работает внутри категории: она определяет, кто интересуется темой."
                action={
                  <Button size="sm" render={<Link href="/categories" />} nativeButton={false}>
                    Создать категорию
                  </Button>
                }
              />
            ) : (
              <>
                <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="Категории">
                  {categories.map((c) => (
                    <CategoryChip key={c.id} category={c} active={c.id === selected?.id} onPick={() => setPicked(c.id)} />
                  ))}
                </ul>
                {selected && (
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-base font-semibold">{selected.name}</h2>
                      <Button variant="outline" size="sm" render={<Link href={`/categories/${selected.id}?tab=invite`} />} nativeButton={false}>
                        Открыть в категории
                        <ArrowUpRightIcon data-icon="inline-end" />
                      </Button>
                    </div>
                    <CategoryInviteTab key={selected.id} category={selected} />
                  </div>
                )}
              </>
            )}
          </TabsContent>

          <TabsContent value="queue">
            <InviteLog />
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  )
}

function CategoryChip({ category, active, onPick }: { category: CategoryView; active: boolean; onPick: () => void }) {
  const { data } = useCategoryGrowth(category.id)
  const invite = data?.invite
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        aria-pressed={active}
        className={cn(
          'flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          active ? 'border-primary/40 bg-primary/10' : 'bg-card/60 hover:bg-card',
        )}
      >
        <span className="flex items-center gap-2">
          <StatusDot tone={!invite ? 'neutral' : invite.enabled ? 'success' : 'neutral'} />
          <span className="truncate text-sm font-medium">{category.name}</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {!invite ? 'Загрузка…' : invite.enabled ? `→ ${invite.target}` : 'Инвайтинг выключен'}
        </span>
      </button>
    </li>
  )
}
