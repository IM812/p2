'use client'

import { useId, useState } from 'react'
import { Section } from '@/components/shared/page-header'
import { Input } from '@/components/ui/input'
import type { WorkerStatus } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

const HEADROOM = 1.3

const gb = (mb: number) => `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} ГБ`

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'warning' | 'danger' }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-background/40 p-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('text-lg font-semibold tabular-nums', tone === 'warning' && 'text-warning', tone === 'danger' && 'text-destructive')}>
        {value}
      </span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

export function WorkerResourcesSection({ worker }: { worker: WorkerStatus | null }) {
  const inputId = useId()
  const [target, setTarget] = useState(800)
  const r = worker?.mode === 'vps' ? worker.resources : null

  if (!worker || worker.mode !== 'vps') return null
  if (!r) {
    return (
      <Section title="Ресурсы воркера" description="Замеры памяти и процессора">
        <p className="p-4 text-sm text-muted-foreground">
          Воркер {worker.workerId} пока не присылает замеры. Обновите его до последней версии — данные появятся через 15 секунд после запуска.
        </p>
      </Section>
    )
  }

  const connected = worker.connectedAccounts
  const heapShare = r.heapUsedMb / r.heapLimitMb
  const cpuPerAccount = connected > 0 ? r.cpuPercent / connected : null
  const n = Math.max(0, target || 0)
  const ramNeeded = r.perAccountMb !== null && r.baselineRssMb !== null ? (r.baselineRssMb + r.perAccountMb * n) * HEADROOM : null
  const coresNeeded = cpuPerAccount !== null ? Math.max(1, Math.ceil(((cpuPerAccount * n) / 100) * HEADROOM)) : null
  const exceedsHeap = ramNeeded !== null && ramNeeded > r.heapLimitMb

  return (
    <Section
      title="Ресурсы воркера"
      description={`${worker.workerId} · Node ${r.nodeVersion} · замер ${new Date(r.sampledAt).toLocaleTimeString('ru-RU')}`}
      bodyClassName="flex flex-col gap-4 p-4 md:p-5"
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Память процесса" value={gb(r.rssMb)} hint={r.baselineRssMb !== null ? `без аккаунтов ${gb(r.baselineRssMb)}` : 'база ещё не замерена'} />
        <Stat
          label="На одну сессию"
          value={r.perAccountMb !== null ? `${r.perAccountMb} МБ` : '—'}
          hint={`${formatNumber(connected)} акк. · ${formatNumber(worker.monitoredChats)} чатов`}
        />
        <Stat
          label="Процессор"
          value={`${r.cpuPercent}%`}
          hint={cpuPerAccount !== null ? `${cpuPerAccount.toFixed(2)}% ядра на сессию` : 'от одного ядра'}
          tone={r.cpuPercent > 80 ? 'warning' : undefined}
        />
        <Stat
          label="Лимит памяти Node"
          value={`${Math.round(heapShare * 100)}%`}
          hint={`${gb(r.heapUsedMb)} из ${gb(r.heapLimitMb)}`}
          tone={heapShare > 0.85 ? 'danger' : heapShare > 0.6 ? 'warning' : undefined}
        />
      </div>

      <p className="text-xs text-muted-foreground">
        Сервер: {r.hostCores} ядер, нагрузка {r.hostLoad1}, свободно {gb(r.hostFreeMb)} из {gb(r.hostTotalMb)} RAM.
      </p>

      <div className="flex flex-col gap-3 rounded-xl border bg-background/40 p-3 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-xs text-muted-foreground">
            Прогноз на количество сессий
          </label>
          <Input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={0}
            step={50}
            value={target}
            onChange={(e) => setTarget(Number(e.target.value))}
            className="w-32 tabular-nums"
          />
        </div>
        {ramNeeded !== null && coresNeeded !== null ? (
          <div className="flex flex-col gap-1 text-sm md:items-end">
            <span>
              Нужно примерно <strong className="tabular-nums">{gb(ramNeeded)} RAM</strong> и{' '}
              <strong className="tabular-nums">{coresNeeded} ядер</strong> (с запасом 30%)
            </span>
            {exceedsHeap && (
              <span className="text-xs text-destructive">
                Больше лимита памяти Node ({gb(r.heapLimitMb)}) — один процесс столько не выдержит.
              </span>
            )}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">Подключите хотя бы один аккаунт, чтобы посчитать прогноз.</span>
        )}
      </div>
    </Section>
  )
}
