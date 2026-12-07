import type { Metadata } from 'next'
import { MessagesTable, type DateRange, type MessagesTableState } from '@/components/applications/messages-table'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { one, type SP } from '@/lib/search-params'
import type { ApplicationStatus, Destination, MessageOutcome } from '@/lib/types'

export const metadata: Metadata = { title: 'Заявки' }

export default async function ApplicationsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  const initial: Partial<MessagesTableState> = {
    view: one(sp.view) === 'all' ? 'all' : 'applications',
    search: one(sp.q),
    categoryId: one(sp.category),
    accountId: one(sp.account),
    chatId: one(sp.chat),
    destination: one(sp.route) as Destination | undefined,
    outcome: one(sp.outcome) as MessageOutcome | undefined,
    applicationStatus: one(sp.status) as ApplicationStatus | undefined,
    range: (one(sp.range) as DateRange | undefined) ?? 'all',
    from: one(sp.from),
    to: one(sp.to),
    page: Number(one(sp.page) ?? 1) || 1,
  }
  return (
    <>
      <PageHeader
        title="Заявки"
        description="Сообщения, прошедшие фильтрацию и обе AI-проверки. Переключитесь на «Все сообщения», чтобы увидеть, на каком этапе и почему сообщение было отклонено."
      />
      <PageBody>
        <div className="overflow-hidden rounded-lg border bg-card">
          <MessagesTable key={JSON.stringify(sp)} initial={initial} syncUrl />
        </div>
      </PageBody>
    </>
  )
}
