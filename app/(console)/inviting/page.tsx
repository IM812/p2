import type { Metadata } from 'next'
import { InvitingPage } from '@/components/growth/inviting-page'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Инвайтинг' }

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  return <InvitingPage initialCategoryId={one(sp.category)} initialTab={one(sp.tab)} />
}
