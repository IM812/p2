'use client'

import { useSyncExternalStore } from 'react'
import Link from 'next/link'
import { ArrowUpRightIcon, CalendarDaysIcon, NetworkIcon } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusDot } from '@/components/shared/status-badge'
import type { Overview } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'
import { eventLevelMeta, periodLabel } from '@/lib/labels'
import type { Period } from '@/lib/types'
import { humanizeError } from "@/lib/error-explain"

function greeting(date: Date) {
  const h = date.getHours()
  if (h < 5) return 'Доброй ночи'
  if (h < 12) return 'Доброе утро'
  if (h < 18) return 'Добрый день'
  return 'Добрый вечер'
}

function ProgressRing({ value, label }: { value: number; label: string }) {
  const r = 52
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(1, value))
  return (
    <div className="relative flex size-36 shrink-0 items-center justify-center sm:size-40" role="img" aria-label={`${label}: ${Math.round(clamped * 100)}%`}>
      <svg viewBox="0 0 120 120" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="9" />
        <circle
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="9"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          className="transition-[stroke-dashoffset] duration-700"
        />
      </svg>
      <span className="flex flex-col items-center leading-tight">
        <span className="text-3xl font-semibold tracking-tight tabular">{Math.round(clamped * 100)}%</span>
        <span className="text-xs text-white/75">{label}</span>
      </span>
    </div>
  )
}

export function HeroCard({ data, period }: { data: Overview | undefined; period: Period }) {
  if (!data) return <Skeleton className="h-[260px] rounded-3xl lg:col-span-2" />
  const { funnel, infra } = data
  const activeShare = infra.accounts ? infra.activeAccounts / infra.accounts : 0

  return (
    <section className="relative overflow-hidden rounded-3xl border border-white/30 bg-gradient-to-br from-[oklch(0.62_0.11_188)] via-[oklch(0.52_0.1_195)] to-[oklch(0.42_0.09_230)] p-5 text-white shadow-[0_20px_50px_-20px_oklch(0.45_0.1_200/0.7)] sm:p-6 lg:col-span-2">
      <div aria-hidden className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full bg-white/15 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-28 left-1/3 size-72 rounded-full bg-[oklch(0.85_0.12_170)]/25 blur-3xl" />
      <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-4">
          <span className="w-fit rounded-full border border-white/30 bg-white/15 px-3 py-1 text-xs font-medium backdrop-blur">
            {periodLabel[period]} · {infra.activeAccounts} аккаунтов в работе
          </span>
          <div className="flex flex-col gap-2">
            <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
              {funnel.applications > 0 ? (
                <>
                  Парсер нашёл <span className="font-serif italic">{formatNumber(funnel.applications)}</span> заявок
                </>
              ) : (
                'Парсер слушает чаты'
              )}
            </h2>
            <p className="max-w-md text-sm text-white/80 text-pretty">
              {formatPercent(funnel.passedFilter, funnel.received)} входящих прошли фильтры, конверсия в заявку —{' '}
              {formatPercent(funnel.applications, funnel.received)}.
            </p>
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-3">
            {[
              { label: 'входящих', value: formatNumber(funnel.received) },
              { label: 'чатов в работе', value: formatNumber(infra.activeChats) },
              { label: 'ошибок', value: formatNumber(funnel.errors) },
            ].map((s, i) => (
              <div key={s.label} className={i > 0 ? 'border-l border-white/25 pl-6' : undefined}>
                <dt className="sr-only">{s.label}</dt>
                <dd className="flex flex-col">
                  <span className="text-xl font-semibold tabular">{s.value}</span>
                  <span className="text-xs text-white/70">{s.label}</span>
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/applications"
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-sm font-medium text-[oklch(0.36_0.075_188)] shadow-sm outline-none transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-white/70"
            >
              Открыть заявки
              <ArrowUpRightIcon aria-hidden className="size-4" />
            </Link>
            <Link
              href="/system"
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/40 bg-white/10 px-4 text-sm font-medium outline-none backdrop-blur transition-colors hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <NetworkIcon aria-hidden className="size-4" />
              Схема системы
            </Link>
          </div>
        </div>
        <ProgressRing value={activeShare} label="аккаунтов активны" />
      </div>
    </section>
  )
}

const noopSubscribe = () => () => {}

/** The server renders in UTC while the browser uses local time, so today's date is only read on the client. */
function useClientToday() {
  const day = useSyncExternalStore(noopSubscribe, () => new Date().toDateString(), () => null)
  return day ? new Date(day) : null
}

export function TodayCard({ data }: { data: Overview | undefined }) {
  const today = useClientToday()
  if (!today) return <Skeleton className="h-[260px] rounded-3xl" />
  return <TodayCardContent data={data} now={today} />
}

function TodayCardContent({ data, now }: { data: Overview | undefined; now: Date }) {
  const monday = new Date(now)
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7))
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday)
    d.setDate(monday.getDate() + i)
    return d
  })
  const weekday = now.toLocaleDateString('ru-RU', { weekday: 'long' })
  const monthYear = now.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })
  const events = data?.recentEvents.slice(0, 3) ?? []

  return (
    <section className="glass flex flex-col gap-4 rounded-3xl border p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-5xl font-semibold tracking-tight text-primary tabular">{String(now.getDate()).padStart(2, '0')}</span>
          <span className="flex flex-col leading-tight">
            <span className="text-base font-semibold capitalize">{weekday}</span>
            <span className="text-xs text-muted-foreground">{monthYear}</span>
          </span>
        </div>
        <span className="glass flex size-9 items-center justify-center rounded-full border">
          <CalendarDaysIcon aria-hidden className="size-4 text-muted-foreground" />
        </span>
      </div>

      <ol className="grid grid-cols-7 gap-1 rounded-2xl bg-white/50 p-1.5" aria-label="Текущая неделя">
        {week.map((d) => {
          const isToday = d.toDateString() === now.toDateString()
          return (
            <li
              key={d.toISOString()}
              aria-current={isToday ? 'date' : undefined}
              className={
                isToday
                  ? 'flex flex-col items-center rounded-xl bg-primary py-1.5 text-primary-foreground shadow-sm'
                  : 'flex flex-col items-center rounded-xl py-1.5 text-muted-foreground'
              }
            >
              <span className="text-[10px] font-medium uppercase">{d.toLocaleDateString('ru-RU', { weekday: 'short' })}</span>
              <span className="text-sm font-semibold tabular">{d.getDate()}</span>
            </li>
          )
        })}
      </ol>

      <ul className="flex flex-col gap-2">
        {!data && Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-11 rounded-xl" />)}
        {data && events.length === 0 && <li className="py-3 text-center text-sm text-muted-foreground">Событий пока нет</li>}
        {events.map((e) => (
          <li key={e.id}>
            <Link
              href={`/events?event=${e.id}`}
              className="flex items-center gap-3 rounded-xl border border-white/70 bg-white/60 px-3 py-2 text-[13px] outline-none transition-colors hover:bg-white/85 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <StatusDot tone={eventLevelMeta[e.level].tone} />
              <span className="min-w-0 flex-1 truncate font-medium">{humanizeError(e.summary)}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                <RelativeTime iso={e.at} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function OverviewGreeting() {
  const now = new Date()
  return (
    <span suppressHydrationWarning>
      {greeting(now)}
    </span>
  )
}
