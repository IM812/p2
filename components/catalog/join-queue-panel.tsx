'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertTriangleIcon, ChevronDownIcon, HourglassIcon, PauseIcon, PlayIcon, PlusIcon, RefreshCwIcon, RotateCcwIcon, ShieldCheckIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { AccountName } from '@/components/accounts/account-name'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { Mono } from '@/components/shared/primitives'
import { StatusDot } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useJoinQueue } from '@/lib/api/hooks'
import type { JoinQueueAccount, JoinQueueItem, JoinQueueView } from '@/lib/api/service'
import { formatClock, formatCountdown, formatDuration, formatRelative, formatShortDateTime, pluralize } from '@/lib/format'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { JoinPacePopover } from './join-pace-popover'
import { humanizeError } from "@/lib/error-explain"

function clockLabel(iso: string, now: number) {
  const d = new Date(iso)
  return d.toDateString() === new Date(now).toDateString() ? formatClock(iso) : formatShortDateTime(iso)
}

const chatName = (i: JoinQueueItem) => i.title ?? i.link.replace(/^https:\/\//, '')

/** One bar, four states: how far the account is through the chats assigned to it. */
function ProgressBar({ a, rejoin }: { a: JoinQueueAccount; rejoin: boolean }) {
  // With auto-rejoin, kicked chats are already counted as queued.
  const parts = [
    { n: a.joined, className: 'bg-success', label: 'в чатах' },
    { n: a.queued, className: 'bg-info/70', label: 'в очереди' },
    { n: rejoin ? 0 : a.kicked, className: 'bg-warning', label: 'исключён' },
    { n: a.failed, className: 'bg-destructive', label: 'ошибки' },
  ].filter((p) => p.n > 0)
  const total = parts.reduce((n, p) => n + p.n, 0)
  return (
    <div
      className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      role="img"
      aria-label={parts.map((p) => `${p.label}: ${p.n}`).join(', ') || 'Чатов нет'}
    >
      {parts.map((p) => (
        <span key={p.label} className={cn('h-full first:rounded-l-full last:rounded-r-full', p.className)} style={{ width: `${(p.n / total) * 100}%` }} />
      ))}
    </div>
  )
}

function NextJoin({ a, now, paused }: { a: JoinQueueAccount; now: number; paused: boolean }) {
  if (paused && a.queued > 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-warning">
        <PauseIcon className="size-4 shrink-0" />
        Вступления остановлены — в очереди {pluralize(a.queued, ['чат', 'чата', 'чатов'])}
      </p>
    )
  }
  if (!a.hasSession) {
    return (
      <p className="flex items-center gap-2 text-sm text-warning">
        <AlertTriangleIcon className="size-4 shrink-0" />
        Аккаунт не авторизован — вступления на паузе
      </p>
    )
  }
  if (a.status !== 'active') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <HourglassIcon className="size-4 shrink-0" />
        Аккаунт не активен — очередь продолжится после включения
      </p>
    )
  }
  if (!a.nextJoinAt) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <ShieldCheckIcon className="size-4 shrink-0 text-success" />
        Очередь пуста — аккаунт во всех назначенных чатах
      </p>
    )
  }
  const left = new Date(a.nextJoinAt).getTime() - now
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">{a.floodUntil ? 'Ограничение Telegram' : 'Следующее вступление'}</span>
        <span className={cn('font-mono text-xl font-semibold tabular-nums', a.floodUntil && 'text-warning')}>
          {left > 0 ? formatCountdown(left) : 'сейчас'}
        </span>
        <span className="text-xs text-muted-foreground">{left > 0 ? `в ${clockLabel(a.nextJoinAt, now)}` : 'в ближайший цикл обработки'}</span>
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">Очередь закончится</span>
        <span className="text-xl font-semibold tabular-nums">≈ {clockLabel(a.finishAt!, now)}</span>
        <span className="text-xs text-muted-foreground">через {formatDuration((new Date(a.finishAt!).getTime() - now) / 1000)}</span>
      </div>
    </div>
  )
}

function QueueList({ a, queue, now }: { a: JoinQueueAccount; queue: JoinQueueView; now: number }) {
  const [retrying, setRetrying] = useState<string | null>(null)
  const start = a.nextJoinAt ? new Date(a.nextJoinAt).getTime() : now

  async function retry(item: JoinQueueItem) {
    setRetrying(item.catalogChatId)
    try {
      await api.retryCatalogJoin(item.catalogChatId, a.accountId)
      await revalidate('catalog')
      toast.success(`«${chatName(item)}» снова в очереди`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setRetrying(null)
    }
  }

  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      {a.upcoming.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Дальше по очереди</span>
          <ol className="flex flex-col">
            {a.upcoming.map((item, i) => {
              const at = Math.max(start + i * queue.joinIntervalSeconds * 1000, new Date(item.nextAttemptAt).getTime())
              return (
                <li key={item.catalogChatId} className="flex items-center gap-3 py-1 text-sm">
                  <span className="w-11 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{formatClock(new Date(at).toISOString())}</span>
                  <span className="min-w-0 flex-1 truncate">{chatName(item)}</span>
                  {item.lastError && (
                    <span className="max-w-40 shrink-0 truncate text-xs text-warning" title={item.lastError}>
                      {humanizeError(item.lastError)}
                    </span>
                  )}
                </li>
              )
            })}
          </ol>
          {a.queued > a.upcoming.length && <span className="text-xs text-muted-foreground">и ещё {pluralize(a.queued - a.upcoming.length, ['чат', 'чата', 'чатов'])}</span>}
        </div>
      )}
      {a.problems.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Требуют внимания</span>
          <ul className="flex flex-col">
            {a.problems.map((item) => (
              <li key={item.catalogChatId} className="flex items-center gap-3 py-1 text-sm">
                <StatusDot tone={item.state === 'kicked' ? 'warning' : 'danger'} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{chatName(item)}</span>
                  <span className="truncate text-xs text-muted-foreground">{item.lastError ? humanizeError(item.lastError) : (item.state === 'kicked' ? 'Аккаунт исключён из чата' : 'Не удалось вступить')}</span>
                </span>
                <Button variant="ghost" size="xs" disabled={retrying !== null} onClick={() => retry(item)}>
                  {retrying === item.catalogChatId ? <Spinner /> : <RotateCcwIcon />}
                  Повторить
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function AccountQueueCard({ a, queue, now }: { a: JoinQueueAccount; queue: JoinQueueView; now: number }) {
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const hasDetails = a.upcoming.length > 0 || a.problems.length > 0
  const checkIn = new Date(a.nextCheckAt).getTime() - now

  async function checkNow() {
    setChecking(true)
    try {
      await api.reconcileCatalogNow(a.accountId)
      await revalidate('catalog', 'chats')
      toast.success('Сверка запущена', { description: 'Реальный список чатов аккаунта сравнивается с назначенными.' })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setChecking(false)
    }
  }

  return (
    <article className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link href={`/accounts/${a.accountId}`} className="min-w-0 hover:underline">
            <AccountName name={a.accountName} category={a.workCategoryName} className="block font-medium" />
          </Link>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular">
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone="success" />в чатах {a.joined}
            </span>
            {a.queued > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone="info" />в очереди {a.queued}
              </span>
            )}
            {a.kicked > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone="warning" />исключён {a.kicked}
              </span>
            )}
            {a.failed > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <StatusDot tone="danger" />ошибки {a.failed}
              </span>
            )}
          </span>
        </div>
        <Button variant="outline" size="sm" onClick={checkNow} disabled={checking || !a.hasSession} className="shrink-0">
          {checking ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Сверить
        </Button>
      </header>

      <ProgressBar a={a} rejoin={queue.autoRejoinKicked} />
      <NextJoin a={a} now={now} paused={queue.joinsPaused} />

      <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheckIcon className="size-3.5" />
          {a.checkedAt ? `Сверка ${formatRelative(a.checkedAt, now)}` : 'Ещё не сверялся'}
          {' · '}
          {checkIn > 60_000 ? `следующая через ${formatDuration(checkIn / 1000)}` : 'следующая в ближайший цикл'}
        </span>
        {hasDetails && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 font-medium text-foreground hover:underline" aria-expanded={open}>
            {open ? 'Скрыть' : a.problems.length ? `Очередь и проблемы · ${a.problems.length}` : 'Показать очередь'}
            <ChevronDownIcon className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
          </button>
        )}
      </footer>

      {open && hasDetails && <QueueList a={a} queue={queue} now={now} />}
    </article>
  )
}

function PauseAllButton({ paused }: { paused: boolean }) {
  const [saving, setSaving] = useState(false)

  async function toggle() {
    setSaving(true)
    try {
      await api.updateSettings({ joinsPaused: !paused })
      await revalidate('catalog', 'settings')
      toast.success(paused ? 'Вступления возобновлены' : 'Все вступления остановлены', {
        description: paused ? 'Аккаунты продолжат вступать по очереди в своём темпе.' : 'Очередь сохранена, сверка чатов продолжает работать.',
      })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Button variant={paused ? 'default' : 'outline'} size="sm" onClick={toggle} disabled={saving}>
      {saving ? <Spinner data-icon="inline-start" /> : paused ? <PlayIcon data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
      {paused ? 'Возобновить все' : 'Остановить все'}
    </Button>
  )
}

export function JoinQueuePanel({ onAdd }: { onAdd: () => void }) {
  const { data, error, isLoading, mutate } = useJoinQueue()
  const now = useNow(1000)

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (isLoading && !data) {
    return (
      <div className="grid gap-3 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-52 rounded-lg" />
        ))}
      </div>
    )
  }
  if (!data) return null

  const working = data.accounts.filter((a) => a.joined + a.queued + a.kicked + a.failed > 0)
  const idle = data.accounts.filter((a) => !working.includes(a))
  const totalQueued = working.reduce((n, a) => n + a.queued, 0)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
        <p className="text-sm text-pretty text-muted-foreground">
          {data.joinsPaused && <span className="font-medium text-warning">Все вступления остановлены · </span>}
          <span className="font-medium text-foreground">
            {totalQueued ? `В очереди ${pluralize(totalQueued, ['вступление', 'вступления', 'вступлений'])}` : 'Очередь пуста'}
          </span>
          {' · '}каждый аккаунт вступает в один чат раз в {formatDuration(data.joinIntervalSeconds)}, реальные чаты сверяются каждые{' '}
          {formatDuration(data.chatSyncIntervalMinutes * 60)}
          {data.autoRejoinKicked ? ', после исключения — повторное вступление' : ''}
        </p>
        <div className="flex items-center gap-2">
          <PauseAllButton paused={data.joinsPaused} />
          <JoinPacePopover key={`${data.joinIntervalSeconds}-${data.chatSyncIntervalMinutes}-${data.autoRejoinKicked}`} queue={data} />
          <Button size="sm" onClick={onAdd}>
            <PlusIcon data-icon="inline-start" />
            Загрузить чаты
          </Button>
        </div>
      </div>

      {working.length === 0 ? (
        <div className="rounded-lg border bg-card">
          <EmptyState
            icon={HourglassIcon}
            title="Аккаунтам пока не назначены чаты"
            description="Вставьте список ссылок и выберите аккаунты — каждый вступит в свои чаты по одному, с безопасной паузой, а потом система будет регулярно проверять, что он действительно в них состоит."
            action={
              <Button onClick={onAdd}>
                <PlusIcon data-icon="inline-start" />
                Загрузить чаты
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {working.map((a) => (
            <AccountQueueCard key={a.accountId} a={a} queue={data} now={now} />
          ))}
        </div>
      )}

      {idle.length > 0 && working.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Без чатов в каталоге: {idle.map((a) => (a.workCategoryName ? `${a.accountName} (${a.workCategoryName})` : a.accountName)).join(', ')}
        </p>
      )}
    </div>
  )
}
