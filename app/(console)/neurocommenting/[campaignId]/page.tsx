import type { Metadata } from 'next'
import { NeurocommentOverview } from '@/components/neurocommenting/neurocomment-overview'

export const metadata: Metadata = { title: 'Нейрокомментинг — обзор' }

export default function NeurocommentingPage() {
  return <NeurocommentOverview />
}
