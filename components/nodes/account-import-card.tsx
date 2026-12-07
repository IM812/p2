'use client'

import { useState } from 'react'
import { RotateCcwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { PlainSelect } from '@/components/shared/plain-select'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useAccountImport } from '@/lib/api/hooks'
import type { ImportStatus } from '@/lib/api/nodes'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

const PACE = [2, 4, 7, 10, 15, 30].map((m) => ({ value: String(m), label: `раз в ${m} мин` }))

const STATUS: Record<ImportStatus, { label: string; className: string }> = {
  pending: { label: 'В очереди', className: 'bg-muted text-muted-foreground' },
  importing: { label: 'Переносится', className: 'bg-primary/10 text-primary' },
  done: { label: 'На ноде', className: 'bg-chart-1/15 text-chart-1' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
  skipped: { label: 'Уже был', className: 'bg-muted text-muted-foreground' },
}

export function AccountImportCard() {
  const { data } = useAccountImport()
  const [busy, setBusy] = useState(false)
  if (!data) return null
  const c = data.counts
  const total = c.pending + c.importing + c.done + c.failed + c.skipped
  if (!total) return null
  const finished = c.done + c.failed + c.skipped
  const pct = (n: number) => `${(n / total) * 100}%`
  const etaMin = c.pending * data.intervalMinutes

  async function update(input: { enabled?: boolean; intervalMinutes?: number }) {
    setBusy(true)
    try {
      await api.setAccountImport(input)
      await revalidate('account-import')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function retry() {
    try {
      const r = await api.retryAccountImport()
      await revalidate('account-import')
      toast.success(r.requeued ? `Вернули в очередь: ${formatNumber(r.requeued)}` : 'Повторять нечего — остались только отозванные сессии')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  return (
    <section className="glass flex flex-col overflow-hidden rounded-2xl border" aria-label="Перенос аккаунтов на ноды">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex min-w-0 flex-col">
          <h2 className="text-sm font-medium">Перенос аккаунтов из таблицы</h2>
          <p className="text-xs text-muted-foreground text-pretty">
            По одному аккаунту с паузой, сразу на наименее загруженную ноду — первый вход в Telegram уже с её IP.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <PlainSelect items={PACE} value={String(data.intervalMinutes)} onChange={(v) => update({ intervalMinutes: Number(v) })} ariaLabel="Темп переноса" />
          <div className="flex items-center gap-2">
            <Switch id="import-enabled" checked={data.enabled} onCheckedChange={(v) => update({ enabled: !!v })} disabled={busy} />
            <label htmlFor="import-enabled" className="text-sm">
              {data.enabled ? 'Идёт' : 'Пауза'}
            </label>
          </div>
        </div>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm">
            <span className="text-xl font-semibold tracking-tight tabular">{formatNumber(c.done)}</span>
            <span className="text-muted-foreground"> перенесено из {formatNumber(total)}</span>
          </p>
          <p className="text-xs text-muted-foreground tabular">
            {c.pending > 0 && data.enabled
              ? `осталось ${formatNumber(c.pending)} · примерно ${etaMin >= 120 ? `${Math.round(etaMin / 60)} ч` : `${etaMin} мин`}`
              : c.pending > 0
                ? `осталось ${formatNumber(c.pending)} · на паузе`
                : `готово: ${formatNumber(finished)}`}
          </p>
        </div>
        <div className="flex h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Перенесено ${c.done}, ошибок ${c.failed}, уже были ${c.skipped}, в очереди ${c.pending}`}>
          <span className="bg-chart-1" style={{ width: pct(c.done) }} />
          <span className="bg-chart-4" style={{ width: pct(c.skipped) }} />
          <span className="bg-destructive/70" style={{ width: pct(c.failed) }} />
          <span className="bg-primary/50" style={{ width: pct(c.importing) }} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-chart-1" aria-hidden />
            На нодах {formatNumber(c.done)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-chart-4" aria-hidden />
            Уже были {formatNumber(c.skipped)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-destructive/70" aria-hidden />
            Ошибки {formatNumber(c.failed)}
          </span>
          {c.failed > 0 && (
            <Button variant="ghost" size="xs" onClick={retry}>
              <RotateCcwIcon data-icon="inline-start" />
              Повторить сетевые ошибки
            </Button>
          )}
        </div>
        {data.recent.length > 0 && (
          <ul className="flex flex-col divide-y rounded-xl border bg-background/50">
            {data.recent.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {r.displayName}
                  {r.username && <span className="text-muted-foreground"> · @{r.username}</span>}
                </span>
                {r.status === 'failed' && r.error && <span className="max-w-xs truncate text-xs text-muted-foreground">{r.error}</span>}
                {r.nodeId && r.status === 'done' && <span className="text-xs text-muted-foreground">{r.nodeId}</span>}
                <Badge variant="outline" className={cn('border-transparent', STATUS[r.status].className)}>
                  {STATUS[r.status].label}
                </Badge>
                {r.doneAt && <RelativeTime iso={r.doneAt} className="text-xs text-muted-foreground" />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
