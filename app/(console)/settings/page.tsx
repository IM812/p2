import type { Metadata } from 'next'
import { SettingsView } from '@/components/settings/settings-view'
import pkg from '@/package.json'

export const metadata: Metadata = { title: 'Настройки' }

export default function SettingsPage() {
  return <SettingsView version={pkg.version} />
}
