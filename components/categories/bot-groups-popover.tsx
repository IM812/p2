'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ExternalLinkIcon, RefreshCwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Mono } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useCategoryBotGroups } from '@/lib/api/hooks'
import type { BotGroupRole, BotGroupStatus } from '@/lib/api/service'
import type { StatusMeta } from '@/lib/labels'
import type { ID } from '@/lib/types'

const ROLE_LABEL: Record<BotGroupRole, string> = { keywords: 'ключевые слова', applications: 'заявки', replies: 'ответы' }

const STATUS: Record<BotGroupStatus, StatusMeta & { fix: string | null }> = {
  ok: { label: 'Всё в порядке', tone: 'success', fix: null },
  unknown: { label: 'Бот не в группе', tone: 'danger', fix: 'Бот ни разу не видел эту группу. Добавьте его в участники и сделайте администратором.' },
  left: { label: 'Бот удалён', tone: 'danger', fix: 'Бота нет в группе или его исключили. Добавьте бота заново и сделайте администратором.' },
  cannot_post: { label: 'Нельзя писать', tone: 'danger', fix: 'Бот в группе, но ему запрещено отправлять сообщения. Разрешите в правах участника или сделайте администратором.' },
  not_admin: {
    label: 'Не администратор',
    tone: 'warning',
    fix: 'Бот пишет, но не видит реакций 👍/👎: Telegram передаёт их только администраторам. Откройте группу → Участники → бот → «Назначить администратором».',
  },
}

export function BotGroupsPopover({ categoryId, trigger }: { categoryId: ID; trigger: React.ReactElement }) {
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const { data, error, isLoading, mutate } = useCategoryBotGroups(open ? categoryId : null)

  async function checkLive() {
    setChecking(true)
    try {
      const fresh = await api.checkCategoryBotGroups(categoryId, true)
      await mutate(fresh, { revalidate: false })
      await revalidate('categories', 'category', 'bot-chats')
      const bad = fresh.groups.filter((g) => g.status !== 'ok').length
      if (bad === 0) toast.success('Права в порядке во всех группах')
      else toast.warning(`Проблемы в ${bad} из ${fresh.groups.length} групп`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setChecking(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} onClick={(e: React.MouseEvent) => e.stopPropagation()} />
      <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)]" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <PopoverHeader>
          <PopoverTitle>Права бота в группах</PopoverTitle>
          <PopoverDescription>
            {data?.botUsername ? <>Бот <Mono>@{data.botUsername}</Mono>. </> : null}
            {data?.live ? 'Проверено в Telegram только что.' : 'По последним данным от Telegram.'}
          </PopoverDescription>
        </PopoverHeader>

        {isLoading && !data && (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        )}
        {error && <p className="text-sm text-destructive">{errorMessage(error)}</p>}
        {data && data.groups.length === 0 && <p className="text-sm text-muted-foreground">Группы для доставки не указаны.</p>}

        {data && data.groups.length > 0 && (
          <ul className="flex flex-col divide-y rounded-md border">
            {data.groups.map((g) => {
              const meta = STATUS[g.status]
              return (
                <li key={g.chatId} className="flex flex-col gap-1.5 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{g.title}</span>
                      <span className="text-xs text-muted-foreground">
                        <Mono>{g.chatId}</Mono> · {g.roles.map((r) => ROLE_LABEL[r]).join(', ')}
                      </span>
                    </div>
                    <StatusBadge meta={meta} />
                  </div>
                  {meta.fix && <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{meta.fix}</p>}
                  {g.error && <p className="text-xs text-destructive">Telegram: {g.error}</p>}
                  {g.link && g.status !== 'ok' && (
                    <a
                      href={g.link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      Открыть группу в Telegram
                      <ExternalLinkIcon className="size-3" aria-hidden />
                    </a>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2">
          <Link href={`/categories/${categoryId}?tab=bot`} className="text-xs text-muted-foreground hover:underline">
            Настройки доставки
          </Link>
          <Button size="sm" variant="outline" onClick={checkLive} disabled={checking}>
            {checking ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
            Проверить в Telegram
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
