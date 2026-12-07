import { EyeIcon, HeartIcon, type LucideIcon, MessageSquareTextIcon, UserPlusIcon } from 'lucide-react'
import type { BoostAction, BoostTaskStatus } from '@/lib/api/boost'

export const ACTION_META: Record<BoostAction, { label: string; short: string; icon: LucideIcon; audience: string; tone: string }> = {
  subscribe: { label: 'Подписка', short: 'Подписка', icon: UserPlusIcon, audience: 'Все аккаунты', tone: 'text-chart-1 bg-chart-1/12' },
  view: { label: 'Просмотры постов', short: 'Просмотр', icon: EyeIcon, audience: 'Все подписчики', tone: 'text-chart-2 bg-chart-2/12' },
  react: { label: 'Реакции', short: 'Реакция', icon: HeartIcon, audience: 'Кроме универсальных', tone: 'text-chart-5 bg-chart-5/12' },
  comment: { label: 'Комментарии', short: 'Комментарий', icon: MessageSquareTextIcon, audience: 'Кроме универсальных', tone: 'text-chart-3 bg-chart-3/15' },
}

export const ACTIONS: BoostAction[] = ['subscribe', 'view', 'react', 'comment']

export const TASK_STATUS: Record<BoostTaskStatus, { label: string; className: string }> = {
  scheduled: { label: 'В очереди', className: 'bg-muted text-muted-foreground' },
  done: { label: 'Выполнено', className: 'bg-chart-1/15 text-chart-1' },
  skipped: { label: 'Пропущено', className: 'bg-chart-3/15 text-chart-3' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
  cancelled: { label: 'Отменено', className: 'bg-muted text-muted-foreground' },
}
