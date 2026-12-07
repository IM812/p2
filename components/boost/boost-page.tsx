'use client'

import { useState } from 'react'
import { PlusIcon, TrendingUpIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { api, revalidate, useBoostCampaigns, useBoostPool } from '@/lib/api/hooks'
import type { BoostCampaign, BoostPool } from '@/lib/api/boost'
import { formatNumber } from '@/lib/format'
import { BoostCampaignCard } from './boost-campaign-card'
import { BoostCampaignDialog } from './boost-campaign-dialog'
import { BoostTaskLog } from './boost-task-log'
import { MutualBoostCard } from './mutual-boost-card'
import { SubscribeDialog } from './subscribe-dialog'

function PoolStrip({ pool }: { pool: BoostPool | undefined }) {
  const tiles = [
    { label: 'Аккаунтов в работе', value: pool?.total, hint: 'подписка и просмотры' },
    { label: 'Универсальных', value: pool?.universal, hint: 'только подписка и просмотры' },
    { label: 'Реакции и комментарии', value: pool?.engaged, hint: 'все, кроме универсальных' },
  ]
  return (
    <dl className="grid gap-2 sm:grid-cols-3">
      {tiles.map((t) => (
        <div key={t.label} className="glass flex flex-col gap-0.5 rounded-2xl border px-4 py-3">
          <dt className="text-xs text-muted-foreground">{t.label}</dt>
          <dd className="flex items-baseline gap-2">
            <span className="text-xl font-semibold tracking-tight tabular">{t.value === undefined ? '—' : formatNumber(t.value)}</span>
            <span className="text-xs text-muted-foreground">{t.hint}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function BoostPage() {
  const { data: campaigns, error, mutate } = useBoostCampaigns()
  const { data: pool } = useBoostPool()
  const [editing, setEditing] = useState<BoostCampaign | 'new' | null>(null)
  const [subscribing, setSubscribing] = useState<BoostCampaign | null>(null)
  const [deleting, setDeleting] = useState<BoostCampaign | null>(null)

  return (
    <>
      <PageHeader
        title="Раскачка каналов"
        description="Аккаунты аккуратно наращивают активность в канале по ступеням: подписка, просмотры, реакции, комментарии. Каждое действие — в случайное время, с дневными лимитами на канал и на аккаунт."
        actions={
          <Button onClick={() => setEditing('new')}>
            <PlusIcon data-icon="inline-start" />
            Добавить канал
          </Button>
        }
      />
      <PageBody>
        <PoolStrip pool={pool} />
        <MutualBoostCard />
        {error ? (
          <ErrorState error={error} onRetry={() => mutate()} />
        ) : !campaigns ? (
          <Skeleton className="h-56 w-full rounded-2xl" />
        ) : !campaigns.length ? (
          <Section>
            <div className="p-4">
              <EmptyState
                icon={TrendingUpIcon}
                title="Каналов пока нет"
                description="Добавьте канал, подпишите на него аккаунты — и система сама начнёт понемногу смотреть посты, ставить реакции и комментировать."
              />
            </div>
          </Section>
        ) : (
          <div className="flex flex-col gap-4">
            {campaigns.map((c) => (
              <BoostCampaignCard key={c.id} campaign={c} pool={pool} onEdit={() => setEditing(c)} onSubscribe={() => setSubscribing(c)} onDelete={() => setDeleting(c)} />
            ))}
          </div>
        )}
        <BoostTaskLog campaigns={campaigns ?? []} />
      </PageBody>

      {editing && <BoostCampaignDialog key={editing === 'new' ? 'new' : editing.id} campaign={editing === 'new' ? null : editing} open onOpenChange={(o) => !o && setEditing(null)} />}
      {subscribing && <SubscribeDialog key={subscribing.id} campaign={subscribing} pool={pool} open onOpenChange={(o) => !o && setSubscribing(null)} />}
      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          destructive
          title={`Удалить раскачку «${deleting.channelTitle || deleting.name}»?`}
          description="Очередь действий удалится. Аккаунты останутся подписанными на канал, реакции и комментарии — на месте."
          confirmLabel="Удалить"
          onConfirm={async () => {
            await api.deleteBoostCampaign(deleting.id)
            await revalidate('boost-campaigns', 'boost-tasks')
            toast.success('Раскачка удалена')
            setDeleting(null)
          }}
        />
      )}
    </>
  )
}
