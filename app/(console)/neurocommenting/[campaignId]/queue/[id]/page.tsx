import type { Metadata } from 'next'
import { NeurocommentWorkspace } from '@/components/neurocommenting/neurocomment-workspace'

export const metadata: Metadata = { title: 'Нейрокомментинг — публикация' }

export default async function NeurocommentItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <NeurocommentWorkspace id={id} />
}
