'use client'

import { useState } from 'react'
import Link from 'next/link'
import { RotateCcwIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DaysToggle } from '@/components/shared/days-toggle'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { Spinner } from '@/components/ui/spinner'
import { api, errorMessage, useCategoryDiagnostics } from '@/lib/api/hooks'
import type { CategoryDiagnostics as Diagnostics, CategoryView, DiagnosticStage } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'
import { StopWordSuggestions } from './stop-word-suggestions'

type Fix = { label: string; tab: string } | { label: string; href: string }

const STAGES: { stage: DiagnosticStage; group: string; label: string; hint: string; fix?: Fix }[] = [
  { stage: 'config', group: 'Фильтр', label: 'Нет правил или пауза', hint: 'У категории нет активных правил фильтрации или она приостановлена.', fix: { label: 'Правила', tab: 'rules' } },
  { stage: 'no_keyword', group: 'Фильтр', label: 'Нет ключевых слов', hint: 'В тексте не нашлось ни одного ключевого слова. Расширьте список синонимами и формами слов.', fix: { label: 'Ключевые слова', tab: 'keywords' } },
  { stage: 'stop_word', group: 'Фильтр', label: 'Стоп-слова', hint: 'Сработал стоп-лист. Посмотрите ниже, какие стоп-слова срабатывают чаще всего — возможно, одно из них слишком общее.', fix: { label: 'Стоп-слова', tab: 'keywords' } },
  { stage: 'duplicate', group: 'Фильтр', label: 'Повторы', hint: 'Такое объявление уже есть в заявке. Это нормально и не требует действий.' },
  { stage: 'limit', group: 'Лимиты', label: 'Лимит из чата', hint: 'Достигнут лимит заявок из одного чата за сутки. Поднимите его в общей информации категории.', fix: { label: 'Лимиты', tab: 'general' } },
  { stage: 'filter_other', group: 'Фильтр', label: 'Прочее', hint: 'Отклонено фильтром по другой причине.' },
  { stage: 'ai1_rejected', group: 'AI № 1', label: 'Не подходит по критериям', hint: 'Первая AI-проверка сочла сообщение нерелевантным. Если ниже видны хорошие сообщения — промпт слишком строгий.', fix: { label: 'AI-промпты', tab: 'prompts' } },
  { stage: 'ai1_confidence', group: 'AI № 1', label: 'Низкая уверенность', hint: 'AI № 1 согласен, но уверенность ниже порога. Снизьте порог в промпте квалификации.', fix: { label: 'AI-промпты', tab: 'prompts' } },
  { stage: 'operator', group: 'Оператор', label: 'Отклонил оператор', hint: 'Оператор поставил 👎 под постом бота.' },
  { stage: 'error', group: 'AI № 2 и доставка', label: 'Ошибки', hint: 'Обработка упала: таймаут AI, ошибка маршрута или создания заявки.', fix: { label: 'Журнал событий', href: '/events?level=error' } },
  { stage: 'pending', group: 'Очередь', label: 'Ждут обработки', hint: 'Сообщения ещё в очереди. Если их много и число не уменьшается — проверьте воркер и AI-ключ.', fix: { label: 'Схема системы', href: '/system' } },
  { stage: 'application', group: 'Итог', label: 'Стали заявками', hint: '' },
]

function verdict(category: CategoryView, d: Diagnostics): { title: string; text: string; stage?: DiagnosticStage } {
  if (category.chatsCount === 0) return { title: 'Категории не назначены чаты', text: 'Сообщениям неоткуда приходить. Назначьте чаты на вкладке «Чаты».' }
  if (category.activeChatsCount === 0) return { title: 'Ни один чат не в мониторинге', text: 'Чаты назначены, но аккаунты их не слушают: проверьте статус чатов и аккаунтов.' }
  if (d.received === 0) {
    return {
      title: `За ${d.days} дн. не пришло ни одного сообщения`,
      text: 'Сообщения теряются ещё до фильтра: аккаунт отключён, чаты молчат или аккаунт вышел из них.',
    }
  }
  const counts = new Map(d.stages.map((s) => [s.stage, s.count]))
  const apps = counts.get('application') ?? 0
  const losses = STAGES.filter((s) => s.stage !== 'application' && s.stage !== 'duplicate').map((s) => ({ ...s, count: counts.get(s.stage) ?? 0 }))
  const worst = losses.sort((a, b) => b.count - a.count)[0]
  if (!worst || worst.count === 0) return { title: `Заявок: ${formatNumber(apps)}`, text: 'Потерь на этапах нет.' }
  return {
    title: `Больше всего отсеивается: ${worst.group} — ${worst.label.toLowerCase()}`,
    text: `${formatNumber(worst.count)} из ${formatNumber(d.received)} сообщений (${formatPercent(worst.count, d.received)}). ${worst.hint}`,
    stage: worst.stage,
  }
}

function FixButton({ fix, onOpenTab }: { fix: Fix; onOpenTab: (tab: string) => void }) {
  if ('href' in fix) {
    return <Button size="xs" variant="outline" render={<Link href={fix.href} />} nativeButton={false}>{fix.label}</Button>
  }
  return <Button size="xs" variant="outline" onClick={() => onOpenTab(fix.tab)}>{fix.label}</Button>
}

const REPLAY_DAYS = 7

function ReprocessButton({ categoryId, onDone }: { categoryId: string; onDone: () => void }) {
  const [running, setRunning] = useState(false)
  const run = async () => {
    if (!window.confirm(`Заново прогнать через текущие правила и AI все отклонённые сообщения за ${REPLAY_DAYS} дн.? Заявки и ваши 👎 не затрагиваются.`)) return
    setRunning(true)
    try {
      const { queued } = await api.reprocessCategory(categoryId, REPLAY_DAYS)
      toast.success(queued ? `В очередь на перепроверку: ${formatNumber(queued)} сообщений` : 'Перепроверять нечего')
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRunning(false)
    }
  }
  return (
    <Button size="sm" variant="outline" onClick={run} disabled={running}>
      {running ? <Spinner data-icon="inline-start" /> : <RotateCcwIcon data-icon="inline-start" />}
      Перепроверить {REPLAY_DAYS} дн.
    </Button>
  )
}

export function CategoryDiagnostics({ category, onOpenTab }: { category: CategoryView; onOpenTab: (tab: string) => void }) {
  const [days, setDays] = useState(7)
  const { data, error, isLoading, mutate } = useCategoryDiagnostics(category.id, days)
  const counts = new Map(data?.stages.map((s) => [s.stage, s.count]) ?? [])
  const v = data ? verdict(category, data) : null
  const max = Math.max(1, ...STAGES.map((s) => counts.get(s.stage) ?? 0))

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Где теряются сообщения"
        description={
          data
            ? <>Входящих за {data.days} дн.: {formatNumber(data.received)}. Последнее: {data.lastReceivedAt ? <RelativeTime iso={data.lastReceivedAt} /> : 'не было'}</>
            : 'Путь сообщений от чата до заявки'
        }
        actions={
          <div className="flex items-center gap-2">
            <ReprocessButton categoryId={category.id} onDone={() => mutate()} />
            <DaysToggle value={days} onChange={setDays} options={[1, 7, 30]} />
          </div>
        }
      >
        {error && <ErrorState error={error} onRetry={() => mutate()} />}
        {isLoading && !data && (
          <div className="flex flex-col gap-2 p-4">
            {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}
          </div>
        )}
        {data && v && (
          <div className="flex flex-col gap-4 p-4">
            <Alert variant={v.stage === undefined && data.received > 0 ? 'default' : 'destructive'}>
              <AlertTitle>{v.title}</AlertTitle>
              <AlertDescription>{v.text}</AlertDescription>
            </Alert>
            {data.received > 0 && (
              <ol className="flex flex-col gap-1.5">
                {STAGES.map((s) => {
                  const n = counts.get(s.stage) ?? 0
                  if (n === 0 && s.stage !== 'application') return null
                  return (
                    <li key={s.stage} className={cn('flex flex-col gap-1 rounded-md px-2 py-1.5 sm:flex-row sm:items-center sm:gap-3', v.stage === s.stage && 'bg-muted')}>
                      <div className="flex min-w-0 items-baseline gap-2 sm:w-64 sm:shrink-0">
                        <span className="w-24 shrink-0 text-xs text-muted-foreground">{s.group}</span>
                        <span className="truncate text-sm">{s.label}</span>
                      </div>
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                          <div
                            className={cn('h-full rounded-full', s.stage === 'application' ? 'bg-success' : v.stage === s.stage ? 'bg-destructive' : 'bg-neutral')}
                            style={{ width: `${(n / max) * 100}%` }}
                          />
                        </div>
                        <span className="w-24 shrink-0 text-right text-xs tabular">
                          {formatNumber(n)} · {formatPercent(n, data.received)}
                        </span>
                        <span className="hidden w-32 shrink-0 justify-end md:flex">{s.fix && n > 0 && <FixButton fix={s.fix} onOpenTab={onOpenTab} />}</span>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </div>
        )}
      </Section>

      {data && (data.filterReasons.length > 0 || data.ai1Samples.length > 0) && (
        <div className="grid gap-4 xl:grid-cols-2">
          {data.filterReasons.length > 0 && (
            <Section title="Частые причины фильтра" description="Какие правила отсекают больше всего">
              <ul className="flex flex-col divide-y">
                {data.filterReasons.map((r) => (
                  <li key={r.reason} className="flex items-baseline justify-between gap-3 px-4 py-2 text-sm">
                    <span className="min-w-0 text-pretty">{r.reason}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular">{formatNumber(r.count)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {data.ai1Samples.length > 0 && (
            <Section title="Последние отказы AI № 1" description="Если здесь есть нужные заявки — смягчите промпт">
              <ul className="flex flex-col divide-y">
                {data.ai1Samples.map((s) => (
                  <li key={s.messageId} className="flex flex-col gap-1 px-4 py-2.5">
                    <Link href={`/applications/${s.messageId}`} className="line-clamp-2 text-sm text-pretty hover:underline">{s.text}</Link>
                    <span className="text-xs text-muted-foreground">
                      <RelativeTime iso={s.at} /> · {s.reason.replace(/^AI № 1:\s*/, '')}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}

      <StopWordSuggestions categoryId={category.id} />
    </div>
  )
}
