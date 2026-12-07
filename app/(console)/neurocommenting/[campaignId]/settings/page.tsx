import type { Metadata } from 'next'
import { NeurocommentSettingsPage } from '@/components/neurocommenting/neurocomment-settings-page'

export const metadata: Metadata = { title: 'Нейрокомментинг — настройки' }

export default function Page() {
  return <NeurocommentSettingsPage />
}
