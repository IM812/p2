'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { BoostCampaign, BoostPool } from '@/lib/api/boost'
import { ServiceError } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'

const SPREADS = [
  { hours: 12, label: '12 ч' },
  { hours: 24, label: 'Сутки' },
  { hours: 72, label: '3 дня' },
  { hours: 168, label: 'Неделя' },
]

export function SubscribeDialog({ campaign, pool, open, onOpenChange }: { campaign: BoostCampaign; pool: BoostPool | undefined; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [spread, setSpread] = useState(72)
  const [limit, setLimit] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const left = Math.max(0, (pool?.total ?? 0) - campaign.members - campaign.subscribeQueued)
  const count = limit ? Math.min(left, Math.max(0, Number(limit) || 0)) : left
  const perHour = count ? count / spread : 0

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      const r = await api.startBoostSubscribe(campaign.id, { spreadHours: spread, limit: Number(limit) || 0 })
      await revalidate('boost-campaigns', 'boost-tasks')
      toast.success(r.planned ? `В очереди ${formatNumber(r.planned)} подписок` : 'Все аккаунты уже подписаны или в очереди', {
        description: r.planned ? `Аккаунты подпишутся по одному в случайные моменты за ${SPREADS.find((s) => s.hours === spread)?.label.toLowerCase()}.` : undefined,
      })
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ServiceError && err.field) setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Подписать аккаунты</DialogTitle>
            <DialogDescription>
              На «{campaign.name}» подпишутся все авторизованные аккаунты, включая универсальных. Каждый — в свой случайный момент, без всплеска подписок.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel>Растянуть на</FieldLabel>
              <ToggleGroup variant="outline" value={[String(spread)]} onValueChange={(v) => v[0] && setSpread(Number(v[0]))} className="w-full">
                {SPREADS.map((s) => (
                  <ToggleGroupItem key={s.hours} value={String(s.hours)} className="flex-1">
                    {s.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="bs-limit">Сколько аккаунтов</FieldLabel>
              <Input id="bs-limit" type="number" min={0} inputMode="numeric" placeholder={`Все — ${formatNumber(left)}`} value={limit} onChange={(e) => (setLimit(e.target.value), setError(''))} />
              {error ? <FieldError>{error}</FieldError> : <FieldDescription>Пусто — все, кто ещё не подписан и не стоит в очереди.</FieldDescription>}
            </Field>
          </FieldGroup>
          <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
            <span className="text-muted-foreground">Темп</span>
            <span className="font-medium tabular">
              {count ? `${formatNumber(count)} подписок · ~${perHour < 1 ? `1 в ${Math.round(60 / perHour)} мин` : `${perHour.toFixed(1)} в час`}` : 'Нет аккаунтов для подписки'}
            </span>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending || !count}>
              {pending && <Spinner data-icon="inline-start" />}
              Поставить в очередь
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
