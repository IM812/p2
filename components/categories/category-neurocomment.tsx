'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowUpRightIcon, LinkIcon, MessageCircleMoreIcon, PlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CampaignProvider, campaignBase } from '@/components/neurocommenting/campaign-context'
import { CampaignStatus } from '@/components/neurocommenting/campaign-status'
import { CampaignSwitch } from '@/components/neurocommenting/neurocomment-shell'
import { NeurocommentSettingsPage } from '@/components/neurocommenting/neurocomment-settings-page'
import { NeurocommentSources } from '@/components/neurocommenting/neurocomment-sources'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useAccounts, useNeurocomment, useNeurocommentCampaigns } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import type { NeurocommentCampaignSummary } from '@/lib/neurocomment'

/** The category's own neurocommenting project, configured in place; the full project pages stay one click away. */
export function CategoryNeurocomment({ category }: { category: CategoryView }) {
  const { data: campaigns, error, mutate } = useNeurocommentCampaigns()
  if (error && !campaigns) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!campaigns) return <Skeleton className="h-64 w-full rounded-xl" />
  const own = campaigns.find((c) => c.categoryId === category.id)
  if (!own) return <NoCampaign category={category} free={campaigns.filter((c) => !c.categoryId)} />
  return (
    <CampaignProvider id={own.id}>
      <CampaignPanel summary={own} />
    </CampaignProvider>
  )
}

function NoCampaign({ category, free }: { category: CategoryView; free: NeurocommentCampaignSummary[] }) {
  const [pending, setPending] = useState<'create' | 'link' | null>(null)
  const [linkId, setLinkId] = useState(free[0]?.id ?? '')
  const items = free.map((c) => ({ value: c.id, label: c.name }))

  async function run(kind: 'create' | 'link', fn: () => Promise<unknown>, success: string) {
    setPending(kind)
    try {
      await fn()
      await revalidate('neurocomment-campaigns', 'neurocomment')
      toast.success(success)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border bg-card">
      <EmptyState
        icon={MessageCircleMoreIcon}
        title="Нейрокомментинг для категории не настроен"
        description="Аккаунты будут оставлять комментарии под новыми постами выбранных каналов — от лица подписчиков, которым интересна тема категории. Описание категории станет описанием продукта."
        action={
          <Button
            size="sm"
            disabled={!!pending}
            onClick={() => run('create', () => api.createNeurocommentCampaign({ name: category.name, categoryId: category.id }), 'Проект создан — выберите аккаунты и каналы')}
          >
            {pending === 'create' ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
            Настроить нейрокомментинг
          </Button>
        }
      />
      {free.length > 0 && (
        <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-center">
          <span className="text-sm text-muted-foreground">Или привяжите существующий проект без категории:</span>
          <div className="flex flex-1 items-center gap-2">
            <Select items={items} value={linkId} onValueChange={(v) => v && setLinkId(String(v))}>
              <SelectTrigger aria-label="Проект для привязки" className="w-full sm:max-w-64">
                <SelectValue placeholder="Выберите проект" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {items.map((i) => (
                    <SelectItem key={i.value} value={i.value}>
                      {i.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              disabled={!linkId || !!pending}
              onClick={() => run('link', () => api.updateNeurocomment(linkId, { categoryId: category.id }), 'Проект привязан к категории')}
            >
              {pending === 'link' ? <Spinner data-icon="inline-start" /> : <LinkIcon data-icon="inline-start" />}
              Привязать
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function CampaignPanel({ summary }: { summary: NeurocommentCampaignSummary }) {
  const { data } = useNeurocomment(summary.id)
  const { data: accounts } = useAccounts()
  const [tab, setTab] = useState('settings')
  const base = campaignBase(summary.id)

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-medium">{summary.name}</h2>
            <StatusBadge meta={summary.mode === 'auto' ? { label: 'Автоматический режим', tone: 'accent' } : { label: 'Режим модерации', tone: 'info' }} />
          </div>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
            <span>каналов: {summary.channels}{summary.pausedChannels ? ` (на паузе ${summary.pausedChannels})` : ''}</span>
            <span>аккаунтов: {summary.accounts}</span>
            <span>опубликовано сегодня: {summary.sentToday}</span>
            {summary.awaitingApproval > 0 && (
              <Link href={`${base}/queue?status=awaiting_approval`} className="text-warning hover:underline">
                ждут подтверждения: {summary.awaitingApproval}
              </Link>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CampaignSwitch data={data} />
          <Button variant="outline" size="sm" render={<Link href={base} />} nativeButton={false}>
            Очередь и аналитика
            <ArrowUpRightIcon data-icon="inline-end" />
          </Button>
        </div>
      </div>

      {data && <CampaignStatus data={data} accounts={accounts} />}

      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
        <TabsList>
          <TabsTrigger value="settings">Стиль и правила</TabsTrigger>
          <TabsTrigger value="sources">Аккаунты и каналы</TabsTrigger>
        </TabsList>
        <TabsContent value="settings">
          <NeurocommentSettingsPage embedded />
        </TabsContent>
        <TabsContent value="sources">
          <NeurocommentSources embedded />
        </TabsContent>
      </Tabs>
    </div>
  )
}
