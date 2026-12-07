import type { Metadata } from 'next'
import { ApplicationDetail } from '@/components/applications/application-detail'

export const metadata: Metadata = { title: 'Заявка' }

export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ApplicationDetail key={id} id={id} />
}
