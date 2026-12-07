import type { Metadata } from 'next'
import { BoostPage } from '@/components/boost/boost-page'

export const metadata: Metadata = { title: 'Раскачка каналов' }

export default function Page() {
  return <BoostPage />
}
