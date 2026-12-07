import type { Metadata } from 'next'
import { LolzMarket } from '@/components/accounts/lolz-market'

export const metadata: Metadata = { title: 'Покупка аккаунтов' }

export default function LolzPage() {
  return <LolzMarket />
}
