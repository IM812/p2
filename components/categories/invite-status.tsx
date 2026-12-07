'use client'

import { RelativeTime } from '@/components/shared/primitives'
import { StatusChecklist, type CheckItem } from '@/components/shared/status-checklist'
import { useAccounts, useInviteTasks } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import type { InviteSettings } from '@/lib/growth-settings'

const OVERDUE_MS = 15 * 60_000

/** One screen answer to "why is nobody invited": settings, the inviter accounts, and where the queue stands. */
export function InviteLiveStatus({ category, saved }: { category: CategoryView; saved: InviteSettings }) {
  const { data: accounts } = useAccounts()
  const pending = useInviteTasks({ categoryId: category.id, status: 'pending', page: 1 }).data
  const done = useInviteTasks({ categoryId: category.id, status: 'done', page: 1 }).data
  const failed = useInviteTasks({ categoryId: category.id, status: 'failed', page: 1 }).data
  const skipped = useInviteTasks({ categoryId: category.id, status: 'skipped', page: 1 }).data

  const senders = category.delivery.senderAccountIds
  const inviterIds = saved.accountIds.length ? saved.accountIds : senders
  const inviters = (accounts ?? []).filter((a) => inviterIds.includes(a.id))
  const usable = inviters.filter((a) => a.status === 'active' && a.hasSession)
  const broken = inviters.filter((a) => !(a.status === 'active' && a.hasSession))

  const nextAt = pending?.items.map((t) => t.nextAttemptAt).sort()[0] ?? null
  const overdue = nextAt ? Date.now() - new Date(nextAt).getTime() > OVERDUE_MS : false
  const errors = [...new Set([...(failed?.items ?? []), ...(skipped?.items ?? [])].map((t) => t.error).filter((e): e is string => !!e))].slice(0, 4)

  const items: CheckItem[] = [
    !saved.enabled
      ? { state: 'bad', title: 'Инвайтинг выключен', detail: 'Включите «Приглашать заинтересованных» и сохраните — иначе новые задачи не создаются' }
      : !saved.target.trim()
        ? { state: 'bad', title: 'Не указано, куда приглашать', detail: 'Заполните ссылку на чат, группу или канал' }
        : { state: 'ok', title: `Приглашаем в ${saved.target}`, detail: saved.mode === 'add' ? 'Добавляем напрямую' : 'Пишем в ЛС со ссылкой' },

    !accounts
      ? { state: 'wait', title: 'Проверяем аккаунты…' }
      : inviters.length === 0
        ? {
            state: senders.length ? 'warn' : 'wait',
            title: 'Инвайтеры не выбраны',
            detail: senders.length ? 'Приглашают сендеры категории' : 'Приглашает сборщик, который нашёл автора',
          }
        : usable.length === 0
          ? { state: 'bad', title: 'Нет рабочих инвайтеров', detail: 'Ни один из выбранных аккаунтов не подключён', lines: broken.map((a) => `${a.displayName}: ${a.lastError ?? a.status}`) }
          : {
              state: broken.length ? 'warn' : 'ok',
              title: `Инвайтеров в работе: ${usable.length} из ${inviters.length}`,
              detail: `${usable.map((a) => a.displayName).join(', ')}. Лимит ${saved.dailyLimitPerAccount} в сутки на аккаунт, пауза ${saved.delayMinutes} мин. Каждый должен состоять в целевом чате.`,
              lines: broken.map((a) => `${a.displayName} не активен: ${a.lastError ?? a.status}`),
            },

    !pending
      ? { state: 'wait', title: 'Проверяем очередь…' }
      : pending.total === 0
        ? { state: 'wait', title: 'Очередь пуста', detail: 'Задачи появятся, когда найдётся автор, прошедший фильтры категории' }
        : overdue
          ? {
              state: 'bad',
              title: `В очереди ${pending.total}, но задачи просрочены`,
              detail: (
                <>
                  Ближайшая должна была уйти <RelativeTime iso={nextAt} />. Проверьте, что инвайтер состоит в целевом чате, а воркер запущен.
                </>
              ),
            }
          : {
              state: 'ok',
              title: `В очереди: ${pending.total}`,
              detail: (
                <>
                  Ближайший инвайт — <RelativeTime iso={nextAt} />
                </>
              ),
            },

    {
      state: (failed?.total ?? 0) > 0 && (done?.total ?? 0) === 0 ? 'bad' : (failed?.total ?? 0) > 0 ? 'warn' : (done?.total ?? 0) > 0 ? 'ok' : 'wait',
      title: `Выполнено: ${done?.total ?? 0}`,
      detail: [failed?.total ? `ошибок: ${failed.total}` : '', skipped?.total ? `пропущено: ${skipped.total}` : ''].filter(Boolean).join(' · ') || 'Ошибок нет',
      lines: errors,
    },
  ]

  return <StatusChecklist title="Что происходит сейчас" description="Обновляется само, пока страница открыта" items={items} />
}
