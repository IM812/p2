'use client'

import { useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { useSyncUrl } from '@/lib/url-state'
import { AdminList } from './admin-list'
import { AuditLog } from './audit-log'

const TABS = [
  { value: 'admins', label: 'Администраторы' },
  { value: 'audit', label: 'Журнал действий' },
]

export function AdminsPage({ initialTab }: { initialTab: string }) {
  const [tab, setTab] = useState(TABS.some((t) => t.value === initialTab) ? initialTab : 'admins')
  useSyncUrl({ tab: tab === 'admins' ? undefined : tab })
  return (
    <>
      <PageHeader
        title="Администраторы"
        description="Отдельные логины и пароли для сотрудников, права по разделам и журнал: кто, когда и что менял."
      />
      <PageBody>
        <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-4">
          <TabsList variant="line" className="border-b">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="px-2.5 text-[13px]">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="admins">
            <AdminList />
          </TabsContent>
          <TabsContent value="audit">
            <AuditLog />
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  )
}
