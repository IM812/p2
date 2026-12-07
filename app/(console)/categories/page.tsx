import type { Metadata } from 'next'
import { CategoriesView } from '@/components/categories/categories-view'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Категории' }

export default async function CategoriesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  return <CategoriesView openCreate={one(sp.create) === '1'} />
}
