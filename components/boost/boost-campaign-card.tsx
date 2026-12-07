'use client'

import { useState } from 'react'
import { ChevronRightIcon, EllipsisIcon, ExternalLinkIcon, ListXIcon, PencilIcon, Trash2Icon, UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { BoostAction, BoostCampaign, BoostPool } from '@/lib/api/boost'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ACTION_META } from './labels'

function channelUrl(link: string) {
  const l = link.trim()
  if (/^https?:\/\//i.test(l)) return l
  if (/^t\.me\//i.test(l)) return `https://${l}`
  return `https://t.me/${l.replace(/^@/, '')}`
}

function Step({
  action,
  enabled,
  value,
  caption,
  rule,
  footer,
}: {
  action: BoostAction
  enabled: boolean
  value: React.ReactNode
  caption: string
  rule: string
  footer?: React.ReactNode
}) {
  const meta = ACTION_META[action]
  const Icon = meta.icon
  return (
    <li className={cn('relative flex min-w-0 flex-1 flex-col gap-3 rounded-xl border bg-background/60 p-3', !enabled && 'opacity-55')}>
      <div className="flex items-center gap-2">
        <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', meta.tone)}>
          <Icon className="size-3.5" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[13px] font-medium leading-tight">{meta.label}</span>
          <span className="truncate text-[11px] text-muted-foreground">{meta.audience}</span>
        </div>
      </div>
      <div className="flex flex-col">
        <span className="text-2xl font-semibold tracking-tight tabular">{enabled ? value : '—'}</span>
        <span className="text-xs text-muted-foreground">{enabled ? caption : 'выключено'}</span>
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground text-pretty">{rule}</p>
      {footer}
    </li>
  )
}

function Connector() {
  return (
    <li aria-hidden className="hidden shrink-0 items-center text-muted-foreground/50 lg:flex">
      <ChevronRightIcon className="size-4" />
    </li>
  )
}

export function BoostCampaignCard({
  campaign: c,
  pool,
  onEdit,
  onSubscribe,
  onDelete,
}: {
  campaign: BoostCampaign
  pool: BoostPool | undefined
  onEdit: () => void
  onSubscribe: () => void
  onDelete: () => void
}) {
  const [toggling, setToggling] = useState(false)
  const s = c.settings
  const total = pool?.total ?? 0
  const memberPct = total ? Math.min(100, Math.round((c.members / total) * 100)) : 0
  const queuedPct = total ? Math.min(100 - memberPct, Math.round((c.subscribeQueued / total) * 100)) : 0
  const title = c.channelTitle || c.name

  async function toggle(on: boolean) {
    setToggling(true)
    try {
      await api.saveBoostCampaign(c.id, { name: c.name, channelLink: c.channelLink, enabled: on, settings: c.settings })
      await revalidate('boost-campaigns')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setToggling(false)
    }
  }

  async function clearQueue() {
    try {
      const r = await api.clearBoostQueue(c.id)
      await revalidate('boost-campaigns', 'boost-tasks')
      toast.success(r.cancelled ? `Отменено задач: ${formatNumber(r.cancelled)}` : 'Очередь уже пуста')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const queuedTotal = c.subscribeQueued + c.stats.view.scheduled + c.stats.react.scheduled + c.stats.comment.scheduled

  return (
    <article className="glass flex flex-col overflow-hidden rounded-2xl border" aria-label={`Раскачка канала ${title}`}>
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary">
          {title.replace(/^@/, '').slice(0, 1).toUpperCase()}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-medium">{title}</h3>
            <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', c.enabled ? 'bg-chart-1/12 text-chart-1' : 'bg-muted text-muted-foreground')}>
              <span className={cn('size-1.5 rounded-full', c.enabled ? 'bg-chart-1' : 'bg-muted-foreground/60')} aria-hidden />
              {c.enabled ? 'Работает' : 'На паузе'}
            </span>
            {c.ownerName && (
              <span className="inline-flex min-w-0 items-center rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary" title={c.auto ? 'Найден взаимной подпиской' : undefined}>
                <span className="truncate">Наш канал · {c.ownerName}</span>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <a href={channelUrl(c.channelLink)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground hover:underline underline-offset-2">
              {c.channelLink.replace(/^https?:\/\//, '')}
              <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
            <span className="tabular">
              {s.hours.from}:00–{s.hours.to}:00
            </span>
            {c.lastActionAt && (
              <span>
                последнее действие <RelativeTime iso={c.lastActionAt} />
              </span>
            )}
            {queuedTotal > 0 && <span className="tabular">в очереди {formatNumber(queuedTotal)}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Switch checked={c.enabled} onCheckedChange={(v) => toggle(!!v)} disabled={toggling} aria-label={c.enabled ? 'Поставить раскачку на паузу' : 'Включить раскачку'} />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="ml-1" aria-label={`Действия с каналом «${title}»`} />}>
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={onEdit}>
                  <PencilIcon />
                  Настройки
                </DropdownMenuItem>
                <DropdownMenuItem onClick={clearQueue}>
                  <ListXIcon />
                  Очистить очередь
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" onClick={onDelete}>
                  <Trash2Icon />
                  Удалить
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <ol className="flex flex-col gap-2 p-3 lg:flex-row lg:items-stretch">
        <Step
          action="subscribe"
          enabled
          value={formatNumber(c.members)}
          caption={total ? `из ${formatNumber(total)} аккаунтов · ${memberPct}%` : 'подписчиков'}
          rule={c.subscribeQueued ? `Ещё ${formatNumber(c.subscribeQueued)} подпишутся по графику` : 'По команде, каждый в свой случайный момент'}
          footer={
            <div className="mt-auto flex flex-col gap-2">
              <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Подписано ${memberPct}%, в очереди ${queuedPct}%`}>
                <span className="bg-chart-1" style={{ width: `${memberPct}%` }} />
                <span className="bg-chart-1/35" style={{ width: `${queuedPct}%` }} />
              </div>
              <Button variant="outline" size="sm" onClick={onSubscribe}>
                <UserPlusIcon data-icon="inline-start" />
                Подписать
              </Button>
            </div>
          }
        />
        <Connector />
        <Step
          action="view"
          enabled={s.view.enabled}
          value={formatNumber(c.stats.view.today)}
          caption={`за сутки${c.stats.view.scheduled ? ` · ещё ${formatNumber(c.stats.view.scheduled)} сегодня` : ''}`}
          rule={`${s.view.share}% подписчиков в день, по ${s.view.posts} ${s.view.posts === 1 ? 'посту' : 'поста'}, не чаще раза в день`}
        />
        <Connector />
        <Step
          action="react"
          enabled={s.react.enabled}
          value={formatNumber(c.stats.react.today)}
          caption={`за сутки${c.stats.react.scheduled ? ` · ещё ${formatNumber(c.stats.react.scheduled)} сегодня` : ''}`}
          rule={`До ${s.react.perDay} в день · ${s.react.emojis.join(' ')}`}
        />
        <Connector />
        <Step
          action="comment"
          enabled={s.comment.enabled}
          value={formatNumber(c.stats.comment.today)}
          caption={`за сутки${c.stats.comment.scheduled ? ` · ещё ${formatNumber(c.stats.comment.scheduled)} сегодня` : ''}`}
          rule={`До ${s.comment.perDay} в день, один на пост, пишет AI`}
        />
      </ol>
    </article>
  )
}
