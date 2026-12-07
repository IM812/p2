'use client'

import { useState } from 'react'
import { ArrowRightIcon, PlayIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { errorMessage } from '@/lib/api/hooks'
import { runBatchPromptTest, type BatchSource, type BatchTestItem, type BatchTestResponse } from '@/lib/api/prompt-test'
import type { CategoryView } from '@/lib/api/service'
import type { StatusMeta } from '@/lib/labels'
import { modelLabel } from '@/lib/labels'
import { formatNumber, formatPercent } from '@/lib/format'
import type { PromptDraft } from './prompt-stage-editor'

type RecentView = 'changed' | 'passed' | 'rejected' | 'all'
type FeedbackView = 'worse' | 'better' | 'wrong' | 'all'
type View = RecentView | FeedbackView

const LIMITS = [
  { value: '20', label: '20 сообщений' },
  { value: '50', label: '50 сообщений' },
  { value: '100', label: '100 сообщений' },
]

const VERDICT: Record<'passed' | 'rejected' | 'error' | 'none', StatusMeta> = {
  passed: { label: 'Заявка', tone: 'success' },
  rejected: { label: 'Не подходит', tone: 'neutral' },
  error: { label: 'Ошибка', tone: 'danger' },
  none: { label: 'Не проверялось', tone: 'neutral' },
}

const isChanged = (i: BatchTestItem) => i.after !== 'error' && i.before !== null && i.before !== i.after
/** The old prompt had a verdict and it differed from the operator; the draft agrees with the operator. */
const isBetter = (i: BatchTestItem) => i.expected !== null && i.before !== null && i.before !== i.expected && i.after === i.expected
/** The old prompt agreed with the operator; the draft does not. */
const isWorse = (i: BatchTestItem) => i.expected !== null && i.before === i.expected && i.after !== 'error' && i.after !== i.expected
const isWrong = (i: BatchTestItem) => i.expected !== null && i.after !== 'error' && i.after !== i.expected

function Row({ item, source }: { item: BatchTestItem; source: BatchSource }) {
  const [open, setOpen] = useState(false)
  const highlight =
    source === 'feedback'
      ? isWorse(item)
        ? 'ring-2 ring-destructive/40'
        : isBetter(item)
          ? 'ring-2 ring-success/40'
          : undefined
      : isChanged(item)
        ? 'ring-2 ring-warning/40'
        : undefined
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="max-w-64 truncate font-medium text-foreground">{item.chatTitle || 'Чат без названия'}</span>
        {item.author && <span>{item.author}</span>}
        <RelativeTime iso={item.receivedAt} />
        <span className="ml-auto flex items-center gap-1.5">
          {item.expected && <span className="text-foreground">Оператор {item.expected === 'passed' ? '👍' : '👎'}</span>}
          <span className="sr-only">Было:</span>
          <StatusBadge meta={VERDICT[item.before ?? 'none']} />
          <ArrowRightIcon aria-label="стало" className="size-3" />
          <StatusBadge meta={VERDICT[item.after]} className={highlight} />
          {item.confidence !== null && <span className="tabular">{item.confidence.toFixed(2)}</span>}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="text-left text-sm leading-relaxed text-pretty whitespace-pre-line outline-none focus-visible:underline"
      >
        <span className={open ? undefined : 'line-clamp-3'}>{item.text}</span>
      </button>
      {item.error ? (
        <p className="text-xs text-destructive">{item.error}</p>
      ) : (
        item.reason && <p className="text-xs leading-relaxed text-muted-foreground">AI: {item.reason}</p>
      )}
    </li>
  )
}

function FeedbackSummary({ items }: { items: BatchTestItem[] }) {
  const judged = items.filter((i) => i.after !== 'error')
  const withBefore = items.filter((i) => i.before !== null)
  const rightBefore = withBefore.filter((i) => i.before === i.expected).length
  const rightAfter = judged.filter((i) => i.after === i.expected).length
  const better = items.filter(isBetter).length
  const worse = items.filter(isWorse).length
  const verdict =
    better > worse ? 'Новый промпт лучше рабочего.' : worse > better ? 'Новый промпт хуже рабочего — сохранять не стоит.' : 'Разницы с рабочим промптом нет.'
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">Станет лучше</span>
          <span className="text-xl font-semibold text-success tabular">+{better}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">Станет хуже</span>
          <span className="text-xl font-semibold text-destructive tabular">−{worse}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">Совпадает с операторами</span>
          <span className="text-sm">
            было <span className="font-medium tabular">{formatPercent(rightBefore, withBefore.length)}</span>, станет{' '}
            <span className="font-medium tabular">{formatPercent(rightAfter, judged.length)}</span>
          </span>
        </div>
      </div>
      <p className="text-sm font-medium">{verdict}</p>
    </div>
  )
}

/** Runs the draft AI № 1 prompt over real messages and compares with the live prompt or with operator 👍/👎. */
export function BatchTester({ category, draft }: { category: CategoryView; draft: PromptDraft }) {
  const [limit, setLimit] = useState('50')
  const [source, setSource] = useState<BatchSource>('feedback')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BatchTestResponse | null>(null)
  const [view, setView] = useState<View>('worse')

  async function run() {
    setRunning(true)
    setError(null)
    try {
      const res = await runBatchPromptTest({
        categoryId: category.id,
        systemPrompt: draft.systemPrompt,
        model: draft.model,
        temperature: draft.temperature,
        minConfidence: draft.minConfidence,
        limit: Number(limit),
        source,
      })
      setResult(res)
      if (res.source === 'feedback') setView(res.items.some(isWorse) ? 'worse' : res.items.some(isBetter) ? 'better' : 'all')
      else setView(res.items.some(isChanged) ? 'changed' : 'all')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setRunning(false)
    }
  }

  const items = result?.items ?? []
  const resultSource = result?.source ?? source
  const errors = items.filter((i) => i.after === 'error').length

  const recentCounts = {
    changed: items.filter(isChanged).length,
    passed: items.filter((i) => i.after === 'passed').length,
    rejected: items.filter((i) => i.after === 'rejected').length,
    all: items.length,
  }
  const feedbackCounts = {
    worse: items.filter(isWorse).length,
    better: items.filter(isBetter).length,
    wrong: items.filter(isWrong).length,
    all: items.length,
  }
  const beforePassed = items.filter((i) => i.before === 'passed').length

  const matches: Record<View, (i: BatchTestItem) => boolean> = {
    changed: isChanged,
    passed: (i) => i.after === 'passed',
    rejected: (i) => i.after === 'rejected',
    worse: isWorse,
    better: isBetter,
    wrong: isWrong,
    all: () => true,
  }
  const shown = items.filter(matches[view])
  const sourceLabel = source === 'feedback' ? 'оценок' : 'сообщений'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Проверка перед сохранением</h3>
          <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
            {source === 'feedback'
              ? `Черновик AI № 1 (${modelLabel(draft.model)}, порог ${draft.minConfidence.toFixed(2)}) проверяет заявки, которые операторы оценили 👍/👎, и считает, сколько решений станет правильнее или хуже, чем у рабочего промпта. Примеры из оценок в промпт не подмешиваются, чтобы проверка была честной.`
              : `Черновик AI № 1 (${modelLabel(draft.model)}, порог ${draft.minConfidence.toFixed(2)}) проверяет последние сообщения категории, прошедшие ключевые слова, и сравнивает с тем, что решил рабочий промпт.`}{' '}
            Ничего не сохраняется и не отправляется в группы.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <ToggleGroup variant="outline" size="sm" value={[source]} onValueChange={(v) => v[0] && setSource(v[0] as BatchSource)} aria-label="На чём проверять">
            <ToggleGroupItem value="feedback">По оценкам 👍/👎</ToggleGroupItem>
            <ToggleGroupItem value="recent">Последние сообщения</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex items-center gap-2 sm:ml-auto">
            <Select
              items={LIMITS.map((o) => ({ ...o, label: o.label.replace('сообщений', sourceLabel) }))}
              value={limit}
              onValueChange={(v) => setLimit(String(v ?? '50'))}
            >
              <SelectTrigger aria-label="Сколько проверить" className="w-36"><SelectValue /></SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {LIMITS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label.replace('сообщений', sourceLabel)}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button onClick={run} disabled={running || !draft.systemPrompt.trim()}>
              {running ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
              {running ? 'Проверяю…' : 'Прогнать'}
            </Button>
          </div>
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">{error}</p>}
      {running && !result && <p className="text-sm text-muted-foreground">Модель проверяет сообщения, обычно это занимает до минуты.</p>}

      {result && (
        <section aria-label="Результат прогона" aria-live="polite" className="overflow-hidden rounded-lg border bg-card">
          <div className="flex flex-col gap-3 border-b p-3">
            {resultSource === 'feedback' ? (
              <FeedbackSummary items={items} />
            ) : (
              <p className="text-sm">
                Было заявок <span className="font-medium tabular">{beforePassed}</span>, станет{' '}
                <span className="font-medium tabular">{recentCounts.passed}</span> из <span className="tabular">{recentCounts.all}</span>. Решение изменилось у{' '}
                <span className="font-medium tabular">{recentCounts.changed}</span>.
              </p>
            )}
            <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
              <p className="text-xs text-muted-foreground">
                Проверено {formatNumber(items.length)}
                {errors > 0 && <span className="text-destructive"> · ошибок {errors}</span>} · токены {formatNumber(result.usage.inputTokens)} /{' '}
                {formatNumber(result.usage.outputTokens)}
              </p>
              {resultSource === 'feedback' ? (
                <ToggleGroup variant="outline" size="sm" value={[view]} onValueChange={(v) => v[0] && setView(v[0] as View)} aria-label="Показать">
                  <ToggleGroupItem value="worse">Хуже · {feedbackCounts.worse}</ToggleGroupItem>
                  <ToggleGroupItem value="better">Лучше · {feedbackCounts.better}</ToggleGroupItem>
                  <ToggleGroupItem value="wrong">Ошибается · {feedbackCounts.wrong}</ToggleGroupItem>
                  <ToggleGroupItem value="all">Все · {feedbackCounts.all}</ToggleGroupItem>
                </ToggleGroup>
              ) : (
                <ToggleGroup variant="outline" size="sm" value={[view]} onValueChange={(v) => v[0] && setView(v[0] as View)} aria-label="Показать">
                  <ToggleGroupItem value="changed">Изменились · {recentCounts.changed}</ToggleGroupItem>
                  <ToggleGroupItem value="passed">Заявки · {recentCounts.passed}</ToggleGroupItem>
                  <ToggleGroupItem value="rejected">Отклонены · {recentCounts.rejected}</ToggleGroupItem>
                  <ToggleGroupItem value="all">Все · {recentCounts.all}</ToggleGroupItem>
                </ToggleGroup>
              )}
            </div>
          </div>
          {shown.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {view === 'changed'
                ? 'Новый промпт решил всё так же, как рабочий.'
                : view === 'worse'
                  ? 'Ни одно правильное решение не сломалось.'
                  : view === 'better'
                    ? 'Новый промпт не исправил ни одной ошибки рабочего.'
                    : view === 'wrong'
                      ? 'Новый промпт во всём согласен с операторами.'
                      : 'Здесь пусто.'}
            </p>
          ) : (
            <ul className="divide-y">
              {shown.map((i) => (
                <Row key={i.messageId} item={i} source={resultSource} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}
