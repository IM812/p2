import type { Metadata } from 'next'
import { AccountHealth } from '@/components/accounts/account-health'

export const metadata: Metadata = { title: 'Здоровье аккаунтов' }

export default function AccountHealthPage() {
  return <AccountHealth />
}
