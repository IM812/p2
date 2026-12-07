'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { CircleCheckIcon, TriangleAlertIcon, UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { formatNumber, pluralize } from '@/lib/format'
import type { ID } from '@/lib/types'

const chats = (n: number) => pluralize(n, ['чат', 'чата', 'чатов'])

/**
 * Shows in how many category chats a spammer can actually reply and queues the missing joins,
 * so nobody has to remember to add each spammer to each group by hand.
 */
export function SpammerCoverage({ categoryId, spammerIds, saved }: { categoryId: ID; spammerIds: ID[]; saved: boolean }) {
  const key = ['category', 'spammer-coverage', categoryId, [...spammerIds].sort().join(',')]
  const { data, isLoading } = useSWR(spammerIds.length ? key : null, () => api.getReplierCoverage(categoryId, spammerIds), { refreshInterval: 30_000 })
  const [pending, setPending] = useState(false)

  if (!spammerIds.length) return null
  if (isLoading || !data) {
    return (
      <div className="flex items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
        <Spinner /> Проверяем, в каких чатах состоят чаттеры…
      </div>
    )
  }
  if (data.chats === 0) {
    return <p className="border-t px-4 py-3 text-xs text-muted-foreground">У категории пока нет чатов — проверять нечего.</p>
  }

  const uncovered = data.chats - data.covered
  const fixable = data.joinable + data.inactive + data.failed
  const percent = Math.round((data.covered / data.chats) * 100)

  async function join() {
    setPending(true)
    try {
      const r = await api.joinSpammersToChats(categoryId)
      await revalidate('category', 'catalog')
      const parts = [
        r.queued ? `в очередь вступлений: ${formatNumber(r.queued)}` : null,
        r.retried ? `повтор после ошибки: ${r.retried}` : null,
        r.enabled ? `включено для ответов: ${r.enabled}` : null,
      ].filter(Boolean)
      const problems = [
        r.unassigned ? `${chats(r.unassigned)} без чаттера — у всех закончились места (лимит 500)` : null,
        r.noLink ? `${chats(r.noLink)} без ссылки — добавьте чаттеров вручную` : null,
      ].filter(Boolean)
      const notify = problems.length ? toast.warning : toast.success
      notify(parts.length ? parts.join(' · ') : 'Добавлять нечего', { description: problems.length ? problems.join('. ') : 'Прогресс — в «Каталог чатов» → «Очередь вступлений».' })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 border-t px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          {uncovered === 0 ? (
            <CircleCheckIcon aria-hidden className="size-4 text-success" />
          ) : (
            <TriangleAlertIcon aria-hidden className="size-4 text-warning" />
          )}
          Чаттеры состоят в {formatNumber(data.covered)} из {chats(data.chats)} категории
        </span>
        <span className="text-xs text-muted-foreground tabular">{percent}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Покрытие чатов чаттерами">
        <div className={cn('h-full rounded-full', uncovered === 0 ? 'bg-success' : 'bg-warning')} style={{ width: `${percent}%` }} />
      </div>

      {uncovered === 0 ? (
        <p className="text-xs text-muted-foreground">В каждом чате есть чаттер, который может ответить на заявку.</p>
      ) : (
        <>
          <p className="text-pretty text-xs leading-relaxed text-muted-foreground">
            В {chats(uncovered)} ответить некому — заявки оттуда не получат ответ в чате
            {data.samples.length > 0 && (
              <>
                : <span className="text-foreground">{data.samples.join(', ')}</span>
                {uncovered - data.queued > data.samples.length && ` и ещё ${formatNumber(uncovered - data.queued - data.samples.length)}`}
              </>
            )}
            .
          </p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular">
            {data.queued > 0 && <li className="text-muted-foreground">в очереди на вступление: {formatNumber(data.queued)}</li>}
            {data.joinable > 0 && <li className="text-foreground">можно добавить: {formatNumber(data.joinable)}</li>}
            {data.inactive > 0 && <li className="text-foreground">чаттер в чате, но не включён: {formatNumber(data.inactive)}</li>}
            {data.failed > 0 && <li className="text-destructive">не удалось вступить: {formatNumber(data.failed)}</li>}
            {data.noLink > 0 && <li className="text-destructive">закрытые без ссылки — только вручную: {formatNumber(data.noLink)}</li>}
          </ul>
        </>
      )}

      <ul className="flex flex-col gap-1 text-xs">
        {data.spammers.map((s) => (
          <li key={s.accountId} className="flex items-center justify-between gap-3 text-muted-foreground">
            <span className="truncate">{s.name}</span>
            <span className="shrink-0 tabular">
              <span className="text-foreground">{formatNumber(s.chats)}</span> из {formatNumber(data.chats)} ·{' '}
              <span className={cn(s.freeSeats === 0 && 'text-destructive')}>{s.freeSeats === 0 ? 'мест нет' : `свободно ${s.freeSeats}`}</span>
            </span>
          </li>
        ))}
      </ul>

      {fixable > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" variant="outline" disabled={pending || !saved} onClick={join}>
            {pending ? <Spinner data-icon="inline-start" /> : <UserPlusIcon data-icon="inline-start" />}
            Добавить чаттеров в {chats(fixable)}
          </Button>
          <span className="text-xs text-muted-foreground">
            {saved ? 'Чаты распределятся между чаттерами с учётом лимита 500 на аккаунт.' : 'Сначала сохраните выбор чаттеров.'}
          </span>
        </div>
      )}
    </div>
  )
}
