import type { Metadata } from 'next'
import { NeurocommentCampaigns } from '@/components/neurocommenting/neurocomment-campaigns'

export const metadata: Metadata = { title: 'Нейрокомментинг — проекты' }

export default function NeurocommentingPage() {
  return <NeurocommentCampaigns />
}
