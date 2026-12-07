'use client'

import { useState } from 'react'
import { EllipsisIcon, ExternalLinkIcon, PencilIcon, PlusIcon, RotateCcwIcon, Trash2Icon, UserPlusIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { TableEmptyRow } from '@/components/shared/data-states'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { RepostMember, RepostSource } from '@/lib/api/repost'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import { channelUrl } from './labels'

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'danger' }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-background/60 px-3 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className={cn('text-lg font-semibold tracking-tight tabular', tone === 'danger' && value > 0 && 'text-destructive')}>{formatNumber(value)}</dd>
    </div>
  )
}

function ChannelCell({ m, onCreate, creating, canEdit }: { m: RepostMember; onCreate: () => void; creating: boolean; canEdit: boolean }) {
  if (m.hasChannel) {
    return m.channelUsername ? (
      <a href={channelUrl(m.channelUsername)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm hover:underline underline-offset-2">
        @{m.channelUsername}
        <ExternalLinkIcon className="size-3 text-muted-foreground" aria-hidden />
      </a>
    ) : (
      <span className="text-sm">{m.channelTitle ?? 'Канал'} · приватный</span>
    )
  }
  if (m.createRequested) return <Badge variant="secondary">создаётся…</Badge>
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="text-xs text-muted-foreground">{m.error ? 'канал не найден' : 'ищем канал…'}</span>
      {canEdit && m.error && (
        <Button size="xs" variant="outline" onClick={onCreate} disabled={creating}>
          {creating ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
          Создать канал
        </Button>
      )}
    </div>
  )
}

export function SourceCard({
  source: s,
  canEdit,
  onEdit,
  onAddAccounts,
  onDelete,
}: {
  source: RepostSource
  canEdit: boolean
  onEdit: () => void
  onAddAccounts: () => void
  onDelete: () => void
}) {
  const [toggling, setToggling] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const withChannel = s.members.filter((m) => m.hasChannel).length
  const missing = s.members.filter((m) => !m.hasChannel && !m.createRequested && m.error)

  async function run(key: string, fn: () => Promise<string | void>) {
    setBusy(key)
    try {
      const text = await fn()
      await revalidate('repost-sources', 'repost-posts')
      if (text) toast.success(text)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function toggle(on: boolean) {
    setToggling(true)
    try {
      await api.saveRepostSource(s.id, {
        link: s.username,
        enabled: on,
        dropAuthor: s.dropAuthor,
        spreadMinutes: s.spreadMinutes,
        channelTitle: s.channelTitle,
        backfill: s.backfill,
      })
      await revalidate('repost-sources')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setToggling(false)
    }
  }

  const createChannels = (ids: string[]) =>
    run(ids.length === 1 ? ids[0] : 'create-all', async () => {
      const r = await api.requestRepostChannels(s.id, ids)
      return r.requested ? `Воркер создаст каналов: ${formatNumber(r.requested)}. Это займёт пару минут.` : 'Каналы уже найдены'
    })

  const cols = canEdit ? 5 : 4

  return (
    <article className="glass flex flex-col overflow-hidden rounded-2xl border" aria-label={`Автопостинг из @${s.username}`}>
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary">
          {(s.title || s.username).slice(0, 1).toUpperCase()}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-medium">{s.title || `@${s.username}`}</h3>
            <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', s.enabled ? 'bg-chart-1/12 text-chart-1' : 'bg-muted text-muted-foreground')}>
              <span className={cn('size-1.5 rounded-full', s.enabled ? 'bg-chart-1' : 'bg-muted-foreground/60')} aria-hidden />
              {s.enabled ? 'Работает' : 'На паузе'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <a href={channelUrl(s.username)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-foreground hover:underline underline-offset-2">
              t.me/{s.username}
              <ExternalLinkIcon className="size-3" aria-hidden />
            </a>
            <span>{s.dropAuthor ? 'копия без пометки' : 'пересылка с пометкой источника'}</span>
            <span>разброс до {s.spreadMinutes} мин</span>
            {s.checkedAt && (
              <span>
                проверен <RelativeTime iso={s.checkedAt} />
              </span>
            )}
          </div>
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-1">
            <Switch checked={s.enabled} onCheckedChange={(v) => toggle(!!v)} disabled={toggling} aria-label={s.enabled ? 'Поставить автопостинг на паузу' : 'Включить автопостинг'} />
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="ml-1" aria-label={`Действия с источником @${s.username}`} />}>
                <EllipsisIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={onEdit}>
                    <PencilIcon />
                    Настройки
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!s.stats.failed}
                    onClick={() =>
                      run('retry', async () => {
                        const r = await api.retryRepostFailed(s.id)
                        return `В очередь вернулось: ${formatNumber(r.requeued)}`
                      })
                    }
                  >
                    <RotateCcwIcon />
                    Повторить ошибки
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem variant="destructive" onClick={onDelete}>
                    <Trash2Icon />
                    Удалить источник
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </header>

      {s.lastError && (
        <p className="border-b bg-destructive/5 px-4 py-2 text-xs text-destructive" role="alert">
          {s.lastError}
        </p>
      )}

      <dl className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4">
        <Stat label="Опубликовано за сутки" value={s.stats.today} />
        <Stat label="В очереди" value={s.stats.scheduled} />
        <Stat label="Ошибок" value={s.stats.failed} tone="danger" />
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-background/60 px-3 py-2.5">
          <dt className="text-[11px] text-muted-foreground">Каналы готовы</dt>
          <dd className="text-lg font-semibold tracking-tight tabular">
            {formatNumber(withChannel)}
            <span className="text-sm font-normal text-muted-foreground"> / {formatNumber(s.members.length)}</span>
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5">
        <h4 className="text-sm font-medium">Аккаунты · {formatNumber(s.members.length)}</h4>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {missing.length > 1 && (
              <Button size="sm" variant="outline" onClick={() => createChannels(missing.map((m) => m.accountId))} disabled={!!busy}>
                {busy === 'create-all' ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
                Создать недостающие каналы · {missing.length}
              </Button>
            )}
            <Button size="sm" onClick={onAddAccounts}>
              <UserPlusIcon data-icon="inline-start" />
              Добавить аккаунты
            </Button>
          </div>
        )}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Аккаунт</TableHead>
            <TableHead>Свой канал</TableHead>
            <TableHead className="text-right">Репостов</TableHead>
            <TableHead>Последний</TableHead>
            {canEdit && <TableHead className="w-10">
              <span className="sr-only">Действия</span>
            </TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {s.members.length === 0 ? (
            <TableEmptyRow cols={cols}>Аккаунтов пока нет — добавьте тех, чьи каналы должны дублировать посты</TableEmptyRow>
          ) : (
            s.members.map((m) => (
              <TableRow key={m.accountId} className="align-top">
                <TableCell>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{m.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {m.username ? `@${m.username}` : '—'}
                      {!m.active && ' · не активен'}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="max-w-64 whitespace-normal">
                  <ChannelCell m={m} canEdit={canEdit} creating={busy === m.accountId} onCreate={() => createChannels([m.accountId])} />
                  {m.error && !m.hasChannel && <p className="mt-1 text-xs text-muted-foreground text-pretty">{m.error}</p>}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {formatNumber(m.done)}
                  {m.scheduled > 0 && <span className="block text-xs text-muted-foreground">+{formatNumber(m.scheduled)} в очереди</span>}
                  {m.failed > 0 && <span className="block text-xs text-destructive">{formatNumber(m.failed)} с ошибкой</span>}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{m.lastRepostAt ? <RelativeTime iso={m.lastRepostAt} /> : '—'}</TableCell>
                {canEdit && (
                  <TableCell>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Убрать ${m.name} из автопостинга`}
                      disabled={!!busy}
                      onClick={() =>
                        run(`rm-${m.accountId}`, async () => {
                          await api.setRepostAccounts(s.id, { remove: [m.accountId] })
                          return `${m.name} убран из автопостинга`
                        })
                      }
                    >
                      {busy === `rm-${m.accountId}` ? <Spinner /> : <XIcon />}
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </article>
  )
}
