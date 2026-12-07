import type { Metadata } from 'next'
import { BasesPage } from '@/components/growth/bases-page'

export const metadata: Metadata = { title: 'Базы и рассылки' }

export default function Page() {
  return <BasesPage />
}
