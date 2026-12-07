import type { Metadata } from 'next'
import { ChatsTable } from '@/components/chats/chats-table'
import { ChatsSubnav } from '@/components/chats/chats-subnav'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import type { ChatQuery } from '@/lib/api/service'
import { one, type SP } from '@/lib/search-params'
import type { ChatStatus } from '@/lib/types'

export const metadata: Metadata = { title: 'Чаты' }

export default async function ChatsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  const initial: ChatQuery = {
    search: one(sp.q),
    accountId: one(sp.account),
    categoryId: one(sp.category),
    status: one(sp.status) as ChatStatus | undefined,
    sort: (one(sp.sort) as ChatQuery['sort']) ?? 'activity',
    dir: (one(sp.dir) as ChatQuery['dir']) ?? 'desc',
    page: Number(one(sp.page) ?? 1),
  }
  return (
    <>
      <ChatsSubnav />
      <PageHeader
        title="Где аккаунты сейчас"
        description="Чаты, в которых аккаунты реально состоят. Выберите несколько строк, чтобы назначить категорию или включить мониторинг. Чтобы аккаунт вступил в новый чат — добавьте его в «Каталог и вступления»."
      />
      <PageBody>
        <div className="overflow-hidden rounded-lg border bg-card">
          <ChatsTable key={JSON.stringify(sp)} initial={initial} initialOpenChat={one(sp.open)} syncUrl />
        </div>
      </PageBody>
    </>
  )
}
