import type { Metadata } from 'next'
import { RepostsPage } from '@/components/reposts/reposts-page'

export const metadata: Metadata = { title: 'Автопостинг каналов' }

export default function Page() {
  return <RepostsPage />
}
