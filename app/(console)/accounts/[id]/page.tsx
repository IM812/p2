import type { Metadata } from 'next'
import { AccountDetail } from '@/components/accounts/account-detail'
import { one, type SP } from '@/lib/search-params'

export const metadata: Metadata = { title: 'Аккаунт' }

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams])
  const tab = one(sp.tab) ?? 'overview'
  return <AccountDetail key={`${id}-${tab}`} id={id} initialTab={tab} />
}
