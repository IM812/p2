import type { Metadata } from 'next'
import { NeurocommentSources } from '@/components/neurocommenting/neurocomment-sources'

export const metadata: Metadata = { title: 'Нейрокомментинг — источники' }

export default function Page() {
  return <NeurocommentSources />
}
