import type { Metadata } from 'next'
import { FeedbackReport } from '@/components/quality/feedback-report'

export const metadata: Metadata = { title: 'Качество заявок' }

export default function QualityPage() {
  return <FeedbackReport />
}
