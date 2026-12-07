import type { Metadata } from 'next'
import { NeurocommentAnalytics } from '@/components/neurocommenting/neurocomment-analytics'

export const metadata: Metadata = { title: 'Нейрокомментинг — аналитика' }

export default function Page() {
  return <NeurocommentAnalytics />
}
