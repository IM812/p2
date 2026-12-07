import type { Metadata } from 'next'
import { ChatDiscovery } from '@/components/catalog/chat-discovery'

export const metadata: Metadata = { title: 'Поиск новых чатов' }

export default function DiscoveryPage() {
  return <ChatDiscovery />
}
