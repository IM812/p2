'use client'

import Link from 'next/link'
import { useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DaysToggle } from '@/components/shared/days-toggle'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { useAiCostReport } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

function money(v: number | null, currency: string | null, digits = 2) {
  if (v === null) return '—'
  return `${v.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${currency ? ` ${currency}` : ''}`
}

export function AiCostByCategory() {
  const [days, setDays] = useState(30)
  const { data, error, mutate } = useAiCostReport(days)
  const maxSpend = Math.max(0, ...(data?.categories.map((c) => c.spend ?? 0) ?? []))
  const median = (() => {
    const v = (data?.categories ?? []).map((c) => c.perApplication).filter((x): x is number => x !== null).sort((a, b) => a - b)
    return v.length ? v[Math.floor(v.length / 2)] : null
  })()

  return (
    <Section
      title="Стоимость заявки по категориям"
      description={
        data && !data.priced
          ? 'Провайдер не публикует прайс моделей — видны только вызовы и токены'
          : 'Оценка по токенам и прайсу моделей; повторы из кэша бесплатны'
      }
      actions={<DaysToggle value={days} onChange={setDays} options={[7, 30, 90]} />}
    >
      {error ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={() => mutate()} />
        </div>
      ) : !data ? (
        <Skeleton className="m-4 h-40" />
      ) : data.categories.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">За {days} дн. не было вызовов AI.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Категория</TableHead>
                <TableHead className="text-right">Вызовов</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Токенов</TableHead>
                <TableHead className="text-right">Расход</TableHead>
                <TableHead className="text-right">Заявок</TableHead>
                <TableHead className="text-right">Цена заявки</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.categories.map((c) => {
                // A category at 3× the median cost per lead is worth a look at its keywords.
                const expensive = median !== null && c.perApplication !== null && c.perApplication > median * 3 && data.categories.length > 2
                const burning = c.applications === 0 && (c.spend ?? 0) > 0
                return (
                  <TableRow key={c.categoryId ?? 'none'}>
                    <TableCell className="max-w-64">
                      <div className="flex min-w-0 flex-col gap-1">
                        {c.categoryId ? (
                          <Link href={`/categories/${c.categoryId}?tab=audience`} className="truncate font-medium hover:underline underline-offset-2">
                            {c.name}
                          </Link>
                        ) : (
                          <span className="truncate text-muted-foreground">{c.name}</span>
                        )}
                        {maxSpend > 0 && c.spend !== null && (
                          <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary/60" style={{ width: `${Math.max(2, (c.spend / maxSpend) * 100)}%` }} />
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatNumber(c.calls)}</TableCell>
                    <TableCell className="hidden text-right font-mono tabular-nums text-muted-foreground sm:table-cell">{formatNumber(c.tokens)}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{money(c.spend, data.currency)}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{c.categoryId ? formatNumber(c.applications) : '—'}</TableCell>
                    <TableCell
                      className={cn('text-right font-mono tabular-nums', (expensive || burning) && 'text-warning')}
                      title={burning ? 'Деньги тратятся, а заявок нет' : expensive ? 'Заметно дороже остальных категорий' : undefined}
                    >
                      {c.categoryId ? (burning ? 'нет заявок' : money(c.perApplication, data.currency)) : '—'}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="font-medium">Итого за {days} дн.</TableCell>
                <TableCell className="text-right font-mono tabular-nums">{formatNumber(data.total.calls)}</TableCell>
                <TableCell className="hidden text-right font-mono tabular-nums sm:table-cell">{formatNumber(data.total.tokens)}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">{money(data.total.spend, data.currency)}</TableCell>
                <TableCell className="text-right font-mono tabular-nums">{formatNumber(data.total.applications)}</TableCell>
                <TableCell className="text-right font-mono font-semibold tabular-nums">{money(data.total.perApplication, data.currency)}</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      )}
    </Section>
  )
}
