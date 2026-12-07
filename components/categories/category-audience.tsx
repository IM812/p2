'use client'

import { useMemo, useState } from 'react'
import { UsersIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { DaysToggle } from '@/components/shared/days-toggle'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { SearchInput } from '@/components/shared/table-controls'
import { useAudienceReport } from '@/lib/api/hooks'
import type { AudienceChat } from '@/lib/api/insights'
import type { CategoryView } from '@/lib/api/service'
import { cn } from '@/lib/utils'

type Filter = 'all' | 'useless' | 'no_keywords' | 'silent' | 'productive'

const FILTERS: { value: Filter; label: string; test: (c: AudienceChat) => boolean }[] = [
  { value: 'all', label: 'Все', test: () => true },
  { value: 'productive', label: 'С заявками', test: (c) => c.applications > 0 },
  { value: 'useless', label: 'Без заявок', test: (c) => c.applications === 0 },
  { value: 'no_keywords', label: 'Ключи — 0', test: (c) => c.received > 0 && c.passedFilter === 0 },
  { value: 'silent', label: 'Молчат', test: (c) => c.received === 0 },
]

const PAGE = 100

function Metric({ label, value, tone }: { label: string; value: number; tone?: 'warn' | 'good' }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('text-lg font-semibold tabular-nums', tone === 'warn' && value > 0 && 'text-warning', tone === 'good' && 'text-success')}>
        {value.toLocaleString('ru-RU')}
      </span>
    </div>
  )
}

export function CategoryAudience({ category }: { category: CategoryView }) {
  const [days, setDays] = useState(7)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [shown, setShown] = useState(PAGE)
  const { data, error, isLoading, mutate } = useAudienceReport(category.id, days)

  const rows = useMemo(() => {
    const test = FILTERS.find((f) => f.value === filter)!.test
    const s = search.trim().toLowerCase()
    return (data?.chats ?? []).filter((c) => test(c) && (!s || c.title.toLowerCase().includes(s) || c.username?.toLowerCase().includes(s)))
  }, [data, filter, search])

  const visible = rows.slice(0, shown)

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Качество аудитории"
        description={`Категория слушает все чаты. Сколько сообщений из каждого за ${days} дн. прошло ключевые слова и стало заявками`}
        actions={<DaysToggle value={days} onChange={setDays} options={[7, 14, 30]} />}
      >
        {isLoading && !data ? (
          <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-5">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-12" />
            ))}
          </div>
        ) : data ? (
          <div className="flex flex-col">
            <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-5">
              <Metric label="Чатов слушает" value={data.totals.chats} />
              <Metric label="Молчат" value={data.totals.silent} tone="warn" />
              <Metric label="Ключи не сработали" value={data.totals.noKeywordHits} tone="warn" />
              <Metric label="Прошли ключи" value={data.totals.passedFilter} />
              <Metric label="Заявок" value={data.totals.applications} tone="good" />
            </div>
            {data.totals.chats > 0 && data.totals.applications === 0 && (
              <p className="border-t bg-warning-soft px-4 py-3 text-sm text-pretty">
                За {days} дн. ни одной заявки. Если ключи почти не срабатывают, в этих чатах просто нет нужной аудитории: добавьте тематические чаты в
                каталог. Если срабатывают, но AI всё отклоняет, уточните ключи и стоп-слова на вкладке «Ключевые слова».
              </p>
            )}
          </div>
        ) : null}
      </Section>

      <Section title="Чаты">
        <div className="flex flex-col gap-2 border-b px-4 py-2.5 lg:flex-row lg:items-center lg:justify-between">
          <ToggleGroup
            size="sm"
            variant="outline"
            value={[filter]}
            onValueChange={(v) => {
              if (!v[0]) return
              setFilter(v[0] as Filter)
              setShown(PAGE)
            }}
            className="flex-wrap justify-start"
            aria-label="Какие чаты показать"
          >
            {FILTERS.map((f) => (
              <ToggleGroupItem key={f.value} value={f.value} className="px-2.5 text-xs">
                {f.label}
                {data && <span className="ml-1 tabular-nums text-muted-foreground">{data.chats.filter(f.test).length}</span>}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <SearchInput value={search} onChange={setSearch} placeholder="Название или @username" className="lg:w-64" />
        </div>

        {data && rows.length === 0 ? (
          <EmptyState icon={UsersIcon} title="Чатов нет" description="В этом фильтре нет ни одного чата." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Чат</TableHead>
                  <TableHead className="text-right">Сообщений</TableHead>
                  <TableHead className="text-right">Прошли ключи</TableHead>
                  <TableHead className="text-right">Заявок</TableHead>
                  <TableHead className="hidden md:table-cell">Последнее</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((c) => (
                  <TableRow key={c.telegramId}>
                    <TableCell className="max-w-72">
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{c.title || 'Без названия'}</span>
                        {c.username && <span className="truncate text-xs text-muted-foreground">@{c.username}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.received}</TableCell>
                    <TableCell className={cn('text-right tabular-nums', c.received > 0 && c.passedFilter === 0 && 'text-muted-foreground')}>{c.passedFilter}</TableCell>
                    <TableCell className="text-right">
                      {c.applications > 0 ? (
                        <Badge variant="secondary" className="tabular-nums">
                          {c.applications}
                        </Badge>
                      ) : (
                        <span className="tabular-nums text-muted-foreground">0</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                      {c.lastMessageAt ? <RelativeTime iso={c.lastMessageAt} /> : '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length > shown && (
              <div className="flex justify-center border-t p-3">
                <Button size="sm" variant="ghost" onClick={() => setShown((n) => n + PAGE)}>
                  Показать ещё {Math.min(PAGE, rows.length - shown)} из {rows.length - shown}
                </Button>
              </div>
            )}
          </div>
        )}
      </Section>
    </div>
  )
}
