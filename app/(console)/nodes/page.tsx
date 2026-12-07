import type { Metadata } from 'next'
import { NodesPage } from '@/components/nodes/nodes-page'

export const metadata: Metadata = { title: 'Ноды' }

export default function Page() {
  return <NodesPage />
}
