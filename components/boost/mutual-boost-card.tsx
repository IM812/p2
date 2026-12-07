'use client'

import { useState } from 'react'
import { RepeatIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { api, errorMessage, revalidate, useBoostMutual } from '@/lib/api/hooks'
import type { BoostMutual } from '@/lib/api/boost'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

const SPREADS = [
  { hours: 24, label: 'Сутки' },
  { hours: 72, label: '3 дня' },
  { hours: 168, label: 'Неделя' },
]

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-background/60 px-3 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="flex items-baseline gap-1.5">
        <span className="text-lg font-semibold tracking-tight tabular">{value}</span>
        {hint && <span className="truncate text-[11px] text-muted-foreground">{hint}</span>}
      </dd>
    </div>
  )
}

function MutualForm({ state }: { state: BoostMutual }) {
  const [subscribers, setSubscribers] = useState(String(state.subscribers))
  const [spread, setSpread] = useState(state.spreadHours)
  const [pending, setPending] = useState(false)
  const dirty = Number(subscribers) !== state.subscribers || spread !== state.spreadHours

  async function save(enabled: boolean, toastText?: string) {
    setPending(true)
    try {
      await api.saveBoostMutual({ enabled, subscribers: Number(subscribers), spreadHours: spread })
      await revalidate('boost-mutual', 'boost-campaigns')
      if (toastText) toast.success(toastText)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  const scanPct = state.total ? Math.min(100, Math.round((state.scanned / state.total) * 100)) : 0

  return (
    <section className={cn('glass flex flex-col overflow-hidden rounded-2xl border', state.enabled && 'border-primary/30')} aria-labelledby="mutual-title">
      <header className="flex items-start gap-3 border-b px-4 py-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary">
          <RepeatIcon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id="mutual-title" className="text-sm font-medium">
            Взаимная подписка наших каналов
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
            Воркер сам находит публичные каналы, которые ведут наши аккаунты, и подписывает на каждый часть остальных аккаунтов — по одному, в случайное время. Дальше
            подписчики понемногу смотрят посты и изредка ставят реакции. Владелец на свой канал не подписывается, комментарии выключены.
          </p>
        </div>
        <Switch
          checked={state.enabled}
          disabled={pending}
          onCheckedChange={(v) => save(!!v, v ? 'Взаимная подписка включена' : 'Взаимная подписка на паузе')}
          aria-label={state.enabled ? 'Поставить взаимную подписку на паузу' : 'Включить взаимную подписку'}
        />
      </header>

      <div className="flex flex-col gap-4 p-4">
        <dl className="grid gap-2 sm:grid-cols-3">
          <Stat label="Найдено наших каналов" value={formatNumber(state.channels)} hint="публичные, где аккаунт — создатель" />
          <Stat label="Проверено аккаунтов" value={`${formatNumber(state.scanned)} / ${formatNumber(state.total)}`} hint={`${scanPct}% · по 2 за цикл`} />
          <Stat label="Цель на канал" value={formatNumber(state.subscribers)} hint="наших подписчиков" />
        </dl>

        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault()
            save(state.enabled, 'Настройки сохранены')
          }}
        >
          <Field className="sm:w-48">
            <FieldLabel htmlFor="mutual-subs">Подписчиков на канал</FieldLabel>
            <Input id="mutual-subs" type="number" min={1} max={500} inputMode="numeric" value={subscribers} onChange={(e) => setSubscribers(e.target.value)} />
          </Field>
          <Field className="sm:flex-1">
            <FieldLabel>Растянуть подписки на</FieldLabel>
            <ToggleGroup variant="outline" value={[String(spread)]} onValueChange={(v) => v[0] && setSpread(Number(v[0]))} className="w-full">
              {SPREADS.map((s) => (
                <ToggleGroupItem key={s.hours} value={String(s.hours)} className="flex-1">
                  {s.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Button type="submit" variant="outline" disabled={pending || !dirty}>
            {pending && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </form>
        <FieldDescription>
          Новые каналы появляются ниже с пометкой «Наш канал». Каждый аккаунт проверяется раз в 3 дня, недостающие подписчики добавляются раз в 10 минут.
        </FieldDescription>
      </div>
    </section>
  )
}

export function MutualBoostCard() {
  const { data, error } = useBoostMutual()
  if (error) return null
  if (!data) return <Skeleton className="h-52 w-full rounded-2xl" />
  return <MutualForm key={`${data.subscribers}-${data.spreadHours}`} state={data} />
}
