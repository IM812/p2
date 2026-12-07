import type { Metadata } from 'next'
import { AccountsView } from '@/components/accounts/accounts-view'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Универсальные аккаунты' }

export default async function AccountsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams
  const status = one(sp.status)
  return <AccountsView key={status ?? 'all'} initialStatus={status} />
}
