'use client'

import { useState } from 'react'
import { PlusIcon, Repeat2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { api, revalidate, useRepostSources } from '@/lib/api/hooks'
import type { RepostSource } from '@/lib/api/repost'
import { useAccess } from '@/lib/use-access'
import { AccountsDialog } from './accounts-dialog'
import { RepostLog } from './repost-log'
import { SourceCard } from './source-card'
import { SourceDialog } from './source-dialog'

export function RepostsPage() {
  const { can } = useAccess()
  const canEdit = can('processing', 'edit')
  const { data: sources, error, mutate } = useRepostSources()
  const [editing, setEditing] = useState<RepostSource | 'new' | null>(null)
  const [addingTo, setAddingTo] = useState<RepostSource | null>(null)
  const [deleting, setDeleting] = useState<RepostSource | null>(null)
  // Dialogs read the live list, so a freshly added member disappears from the picker right away.
  const addingSource = addingTo && sources?.find((s) => s.id === addingTo.id)

  return (
    <>
      <PageHeader
        title="Автопостинг каналов"
        description="Аккаунты ведут свои каналы сами: каждый новый пост канала-источника пересылается в их каналы, каждым аккаунтом в своё случайное время. Работает в фоне на сервере."
        actions={
          canEdit && (
            <Button onClick={() => setEditing('new')}>
              <PlusIcon data-icon="inline-start" />
              Добавить источник
            </Button>
          )
        }
      />
      <PageBody>
        {error ? (
          <ErrorState error={error} onRetry={() => mutate()} />
        ) : !sources ? (
          <Skeleton className="h-72 w-full rounded-2xl" />
        ) : !sources.length ? (
          <Section>
            <div className="p-4">
              <EmptyState
                icon={Repeat2Icon}
                title="Источников пока нет"
                description="Добавьте публичный канал, например https://t.me/fondvo, и выберите аккаунты — их каналы начнут дублировать его новые посты."
              />
            </div>
          </Section>
        ) : (
          <div className="flex flex-col gap-4">
            {sources.map((s) => (
              <SourceCard key={s.id} source={s} canEdit={canEdit} onEdit={() => setEditing(s)} onAddAccounts={() => setAddingTo(s)} onDelete={() => setDeleting(s)} />
            ))}
          </div>
        )}
        <RepostLog sources={sources ?? []} />
      </PageBody>

      {editing && <SourceDialog key={editing === 'new' ? 'new' : editing.id} source={editing === 'new' ? null : editing} open onOpenChange={(o) => !o && setEditing(null)} />}
      {addingSource && <AccountsDialog key={addingSource.id} source={addingSource} open onOpenChange={(o) => !o && setAddingTo(null)} />}
      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          destructive
          title={`Удалить источник @${deleting.username}?`}
          description="Очередь репостов удалится. Уже опубликованные посты останутся в каналах аккаунтов."
          confirmLabel="Удалить"
          onConfirm={async () => {
            await api.deleteRepostSource(deleting.id)
            await revalidate('repost-sources', 'repost-posts')
            toast.success('Источник удалён')
            setDeleting(null)
          }}
        />
      )}
    </>
  )
}
