'use client'

import { useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { useSyncUrl } from '@/lib/url-state'
import { AuthorList } from './author-list'
import { GlobalStopWordsEditor } from './global-stop-words'

const TABS = [
  { value: 'block', label: 'Чёрный список' },
  { value: 'exempt', label: 'Без лимита' },
  { value: 'stop-words', label: 'Общие стоп-слова' },
]

export function GuardPage({ initialTab }: { initialTab: string }) {
  const [tab, setTab] = useState(TABS.some((t) => t.value === initialTab) ? initialTab : 'block')
  useSyncUrl({ tab: tab === 'block' ? undefined : tab })
  return (
    <>
      <PageHeader
        title="Авторы и стоп-слова"
        description="Отсев до фильтров и AI: заблокированные авторы, исключения из лимита на автора и стоп-слова для всех категорий."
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
          <TabsContent value="block">
            <AuthorList kind="block" />
          </TabsContent>
          <TabsContent value="exempt">
            <AuthorList kind="exempt" />
          </TabsContent>
          <TabsContent value="stop-words">
            <GlobalStopWordsEditor />
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  )
}
