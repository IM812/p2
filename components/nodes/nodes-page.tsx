'use client'

import { PageBody, PageHeader } from '@/components/shared/page-header'
import { ErrorState } from '@/components/shared/data-states'
import { useNodes } from '@/lib/api/hooks'
import { AccountImportCard } from './account-import-card'
import { NodeAccounts } from './node-accounts'
import { NodeCards } from './node-cards'

export function NodesPage() {
  const { data, error, mutate } = useNodes()
  return (
    <>
      <PageHeader
        title="Ноды"
        description="Серверы со своими IP. Нода держит подключения закреплённых за ней аккаунтов, а все действия от их имени идут через её IP — Telegram видит один адрес на аккаунт."
      />
      <PageBody>
        {error && !data ? (
          <ErrorState error={error} onRetry={() => mutate()} />
        ) : (
          <div className="flex flex-col gap-6">
            <NodeCards data={data} />
            <AccountImportCard />
            <NodeAccounts data={data} />
          </div>
        )}
      </PageBody>
    </>
  )
}
