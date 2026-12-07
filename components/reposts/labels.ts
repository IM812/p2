import type { RepostStatus } from '@/lib/api/repost'

export const REPOST_STATUS: Record<RepostStatus, { label: string; className: string }> = {
  scheduled: { label: 'В очереди', className: 'bg-muted text-muted-foreground' },
  sending: { label: 'Отправляется', className: 'bg-chart-2/12 text-chart-2' },
  done: { label: 'Опубликован', className: 'bg-chart-1/15 text-chart-1' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
  cancelled: { label: 'Отменён', className: 'bg-muted text-muted-foreground' },
}

export function channelUrl(username: string) {
  return `https://t.me/${username.replace(/^@/, '')}`
}
