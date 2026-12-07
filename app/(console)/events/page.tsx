import type { Metadata } from 'next'
import { EventsTable, type EventsTableState } from '@/components/events/events-table'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { one, type SP } from '@/lib/search-params'
import type { EventLevel, EventType } from '@/lib/types'

export const metadata: Metadata = { title: 'Журнал событий' }

export default async function EventsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  const initial: Partial<EventsTableState> = {
    search: one(sp.q),
    level: one(sp.level) as EventLevel | undefined,
    type: one(sp.type) as EventType | undefined,
    accountId: one(sp.account),
    categoryId: one(sp.category),
    chatId: one(sp.chat),
    period: (one(sp.period) as EventsTableState['period']) ?? 'all',
    page: Number(one(sp.page) ?? 1) || 1,
    openEvent: one(sp.event),
  }
  return (
    <>
      <PageHeader
        title="Журнал событий"
        description="Технический журнал подключений, этапов обработки и ошибок. Нажмите на событие, чтобы открыть подробности."
      />
      <PageBody>
        <div className="overflow-hidden rounded-lg border bg-card">
          <EventsTable key={JSON.stringify(sp)} initial={initial} syncUrl />
        </div>
      </PageBody>
    </>
  )
}
