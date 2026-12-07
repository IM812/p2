import type { Metadata } from 'next'
import { CategoryDetail } from '@/components/categories/category-detail'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Категория' }

export default async function CategoryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const tab = one(sp.tab) ?? 'general'
  return <CategoryDetail key={`${id}-${tab}`} id={id} initialTab={tab} />
}
