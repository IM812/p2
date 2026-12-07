import type { Metadata } from 'next'
import { CatalogView } from '@/components/catalog/catalog-view'
import { ChatsSubnav } from '@/components/chats/chats-subnav'
import { PageBody, PageHeader } from '@/components/shared/page-header'

export const metadata: Metadata = { title: 'Каталог и вступления' }

export default function CatalogPage() {
  return (
    <>
      <ChatsSubnav />
      <PageHeader
        title="Каталог и вступления"
        description="Где аккаунты должны состоять. Система сверяет каталог с реальными чатами, вступает в недостающие с паузами, отмечает исключения и показывает чаты, куда аккаунт добавили посторонние."
      />
      <PageBody>
        <CatalogView />
      </PageBody>
    </>
  )
}
