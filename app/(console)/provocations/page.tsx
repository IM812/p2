import type { Metadata } from 'next'
import { ProvocationsPage } from '@/components/provocations/provocations-page'

export const metadata: Metadata = { title: 'Провокатор и отвечающий' }

export default function Page() {
  return <ProvocationsPage />
}
