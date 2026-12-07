import type { InviteStatus, VkLeadStatus, VkRole } from '@/lib/api/growth'
import { cn } from '@/lib/utils'

export const INVITE_STATUS: Record<InviteStatus, { label: string; className: string }> = {
  pending: { label: 'В очереди', className: 'bg-muted text-muted-foreground' },
  done: { label: 'Выполнено', className: 'bg-chart-2/15 text-chart-2' },
  skipped: { label: 'Пропущено', className: 'bg-warning/15 text-foreground' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
}

export const VK_LEAD_STATUS: Record<VkLeadStatus, { label: string; className: string }> = {
  new: { label: 'Новый', className: 'bg-primary/10 text-primary' },
  replied: { label: 'Ответили', className: 'bg-chart-2/15 text-chart-2' },
  rejected: { label: 'Отсеян AI', className: 'bg-muted text-muted-foreground' },
  failed: { label: 'Ошибка ответа', className: 'bg-destructive/10 text-destructive' },
  dismissed: { label: 'Скрыт', className: 'bg-muted text-muted-foreground' },
}

export const VK_ROLE_LABEL: Record<VkRole, string> = { parser: 'Парсер', sender: 'Сендер (ЛС)', spammer: 'Чаттер (комментарии)' }

export function Pill({ className, children }: { className?: string; children: React.ReactNode }) {
  return <span className={cn('inline-flex h-5 items-center rounded-md px-1.5 text-xs font-medium whitespace-nowrap', className)}>{children}</span>
}
