import type { Metadata } from 'next'
import { AdminsPage } from '@/components/admins/admins-page'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Администраторы' }

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const tab = one((await searchParams).tab) ?? 'admins'
  return <AdminsPage initialTab={tab} />
}
