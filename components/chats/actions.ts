'use client'

import { toast } from 'sonner'
import { api, revalidate } from '@/lib/api/hooks'
import { pluralize } from '@/lib/format'
import type { ID } from '@/lib/types'

export async function runBulk(ids: ID[], patch: Parameters<typeof api.bulkUpdateChats>[1]) {
  const res = await api.bulkUpdateChats(ids, patch)
  await revalidate('chats', 'chat', 'accounts', 'account', 'categories', 'category', 'overview', 'events')
  if (res.skipped > 0) {
    toast.warning(`Обновлено: ${res.updated}. Пропущено: ${res.skipped}`, {
      description:
        patch.status === 'active'
          ? 'Мониторинг включается только для чатов с категорией, без ошибок доступа и на активном аккаунте.'
          : 'Часть чатов уже находилась в нужном состоянии.',
    })
  } else {
    toast.success(`Обновлено: ${pluralize(res.updated, ['чат', 'чата', 'чатов'])}`)
  }
  return res
}
