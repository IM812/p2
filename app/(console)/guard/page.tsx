import type { Metadata } from 'next'
import { GuardPage } from '@/components/guard/guard-page'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Авторы и стоп-слова' }

export default async function Page({ searchParams }: { searchParams: Promise<SP> }) {
  const tab = one((await searchParams).tab) ?? 'block'
  return <GuardPage key={tab} initialTab={tab} />
}
