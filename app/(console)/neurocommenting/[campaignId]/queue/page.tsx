import { Suspense } from 'react'
import type { Metadata } from 'next'
import { NeurocommentQueue } from '@/components/neurocommenting/neurocomment-queue'

export const metadata: Metadata = { title: 'Нейрокомментинг — очередь' }

export default function NeurocommentQueuePage() {
  return (
    <Suspense>
      <NeurocommentQueue />
    </Suspense>
  )
}
