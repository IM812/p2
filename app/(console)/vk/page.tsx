import type { Metadata } from 'next'
import { VkPage } from '@/components/growth/vk-page'

export const metadata: Metadata = { title: 'ВКонтакте' }

export default function Page() {
  return <VkPage />
}
