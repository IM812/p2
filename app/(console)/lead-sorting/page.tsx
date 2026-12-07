import type { Metadata } from 'next'
import { LeadSortingPage } from '@/components/growth/lead-sorting-page'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Сортировка лидов' }

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  return <LeadSortingPage initialCategoryId={one(sp.category)} />
}
