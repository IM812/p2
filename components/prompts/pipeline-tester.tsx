'use client'

import { useState } from 'react'
import { AlertTriangleIcon, CheckIcon, CircleDashedIcon, LoaderIcon, PlayIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { FilterResult } from '@/components/filters/filter-tester'
import { JsonView } from '@/components/shared/primitives'
import { errorMessage, useChats, useRules } from '@/lib/api/hooks'
import { runPromptTest, type PromptTestResponse, type QualificationOutput, type RoutingOutput } from '@/lib/api/prompt-test'
import type { CategoryView } from '@/lib/api/service'
import { evaluateFilters, type FilterEvaluation } from '@/lib/filter-engine'
import { destinationMeta, modelLabel } from '@/lib/labels'
import { cn } from '@/lib/utils'
import type { PromptDraft } from './prompt-stage-editor'

type StepStatus = 'idle' | 'running' | 'passed' | 'failed' | 'error' | 'skipped'

interface RunState {
  filter: { status: StepStatus; result?: FilterEvaluation }
  ai1: { status: StepStatus; response?: PromptTestResponse<QualificationOutput>; error?: string }
  ai2: { status: StepStatus; response?: PromptTestResponse<RoutingOutput>; error?: string }
}

const IDLE: RunState = { filter: { status: 'idle' }, ai1: { status: 'idle' }, ai2: { status: 'idle' } }
const NO_CHAT = '__none'

function Step({ index, title, subtitle, status, children }: { index: number; title: string; subtitle: string; status: StepStatus; children?: React.ReactNode }) {
  const Icon = { idle: CircleDashedIcon, running: LoaderIcon, passed: CheckIcon, failed: XIcon, error: AlertTriangleIcon, skipped: CircleDashedIcon }[status]
  const label = { idle: 'Ожидает', running: 'Выполняется', passed: 'Пройден', failed: 'Отклонено', error: 'Ошибка', skipped: 'Не выполнялся' }[status]
  return (
    <li className="group relative flex gap-3 pb-5 last:pb-0">
      <span aria-hidden className="absolute top-7 bottom-0 left-[13px] w-px bg-border group-last:hidden" />
      <span
        className={cn(
          'relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border bg-card text-xs font-medium',
          status === 'passed' && 'border-success/30 bg-success-soft text-success',
          status === 'failed' && 'border-warning/40 bg-warning-soft text-warning',
          status === 'error' && 'border-destructive/30 bg-danger-soft text-destructive',
          status === 'running' && 'border-primary/40 text-primary',
        )}
      >
        {status === 'idle' ? index : <Icon aria-hidden className={cn('size-3.5', status === 'running' && 'animate-spin')} />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-xs text-muted-foreground">{subtitle}</span>
          <span className="ml-auto text-xs text-muted-foreground">{label}</span>
        </div>
        {children}
      </div>
    </li>
  )
}

export function PipelineTester({ category, drafts }: { category: CategoryView; drafts: { qualification: PromptDraft; routing: PromptDraft } }) {
  const [message, setMessage] = useState('')
  const [chatId, setChatId] = useState<string>(NO_CHAT)
  const [ignoreFilter, setIgnoreFilter] = useState(false)
  const [state, setState] = useState<RunState>(IDLE)
  const [running, setRunning] = useState(false)
  const { data: rules } = useRules({ categoryId: category.id })
  const { data: chats } = useChats({ categoryId: category.id, pageSize: 100, sort: 'title', dir: 'asc' })
  const chat = chats?.items.find((c) => c.id === chatId)
  const chatItems = [{ value: NO_CHAT, label: 'Не указан' }, ...(chats?.items ?? []).map((c) => ({ value: c.id, label: c.title }))]

  async function run(e: React.FormEvent) {
    e.preventDefault()
    if (!rules) return
    setRunning(true)
    const next: RunState = { filter: { status: 'running' }, ai1: { status: 'idle' }, ai2: { status: 'idle' } }
    setState(next)
    const context = { categoryName: category.name, categoryDescription: category.description, chatTitle: chat?.title }

    const filter = evaluateFilters(message, rules, { categoryId: category.id, chatId: chat?.id ?? null })
    next.filter = { status: filter.passed ? 'passed' : 'failed', result: filter }
    if (!filter.passed && !ignoreFilter) {
      next.ai1 = { status: 'skipped' }
      next.ai2 = { status: 'skipped' }
      setState({ ...next })
      setRunning(false)
      return
    }

    next.ai1 = { status: 'running' }
    setState({ ...next })
    try {
      const d = drafts.qualification
      const res = await runPromptTest<QualificationOutput>({ stage: 'qualification', systemPrompt: d.systemPrompt, model: d.model, temperature: d.temperature, message, context })
      const passed = res.output.relevant && res.output.confidence >= d.minConfidence
      next.ai1 = { status: passed ? 'passed' : 'failed', response: res }
      if (!passed) {
        next.ai2 = { status: 'skipped' }
        setState({ ...next })
        setRunning(false)
        return
      }
    } catch (err) {
      next.ai1 = { status: 'error', error: errorMessage(err) }
      next.ai2 = { status: 'skipped' }
      setState({ ...next })
      setRunning(false)
      return
    }

    next.ai2 = { status: 'running' }
    setState({ ...next })
    try {
      const d = drafts.routing
      const res = await runPromptTest<RoutingOutput>({ stage: 'routing', systemPrompt: d.systemPrompt, model: d.model, temperature: d.temperature, message, context })
      next.ai2 = { status: 'passed', response: res }
    } catch (err) {
      next.ai2 = { status: 'error', error: errorMessage(err) }
    }
    setState({ ...next })
    setRunning(false)
  }

  const q = state.ai1.response?.output
  const r = state.ai2.response?.output
  const finished = !running && state.filter.status !== 'idle'
  const failedAt =
    state.ai2.status === 'error' ? 'AI-проверка № 2' :
    state.ai1.status === 'error' ? 'AI-проверка № 1' :
    state.ai1.status === 'failed' ? 'AI-проверка № 1' :
    state.filter.status === 'failed' && !ignoreFilter ? 'Фильтрация' : null

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
      <form onSubmit={run} className="flex flex-col gap-4 rounded-lg border bg-card p-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="pipe-msg">Исходное сообщение</FieldLabel>
            <Textarea id="pipe-msg" rows={6} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Вставьте пример сообщения из Telegram-чата" />
          </Field>
          <Field>
            <FieldLabel htmlFor="pipe-chat">Чат-источник</FieldLabel>
            <Select items={chatItems} value={chatId} onValueChange={(v) => setChatId(String(v ?? NO_CHAT))}>
              <SelectTrigger id="pipe-chat" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {chatItems.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>Нужен для правил отдельного чата и переменной {'{chat_title}'}.</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Switch id="pipe-ignore" checked={ignoreFilter} onCheckedChange={setIgnoreFilter} />
            <FieldContent>
              <FieldLabel htmlFor="pipe-ignore">Продолжить при отклонении фильтром</FieldLabel>
              <FieldDescription>Позволяет проверить промпты на сообщениях, которые не прошли бы фильтр.</FieldDescription>
            </FieldContent>
          </Field>
        </FieldGroup>
        <Button type="submit" disabled={running || !message.trim() || !rules}>
          {running ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
          {running ? 'Выполняется…' : 'Запустить оба этапа'}
        </Button>
        <p className="text-xs text-muted-foreground text-pretty">
          Фильтрация выполняется локально по правилам категории. Этапы 1 и 2 — реальные вызовы моделей через Vercel AI Gateway с текущими черновиками промптов (включая несохранённые изменения). Заявка не создаётся.
        </p>
      </form>

      <section aria-label="Результат прогона" aria-live="polite" className="rounded-lg border bg-card p-4">
        <ol className="flex flex-col">
          <Step index={1} title="Фильтрация" subtitle="ключевые и стоп-слова" status={state.filter.status}>
            {state.filter.result && <FilterResult result={state.filter.result} />}
            {state.filter.status === 'failed' && ignoreFilter && <p className="text-xs text-warning">Фильтр отклонил сообщение, но проверка продолжена по вашему выбору.</p>}
          </Step>
          <Step index={2} title="AI-проверка № 1" subtitle={`квалификация · ${modelLabel(drafts.qualification.model)}`} status={state.ai1.status}>
            {state.ai1.error && <p className="text-sm text-destructive" role="alert">{state.ai1.error}</p>}
            {q && (
              <>
                <p className="text-sm">
                  {q.relevant ? 'Модель считает сообщение релевантным' : 'Модель считает сообщение нерелевантным'}, уверенность{' '}
                  <span className="font-medium tabular">{q.confidence.toFixed(2)}</span> при пороге <span className="tabular">{drafts.qualification.minConfidence.toFixed(2)}</span>.
                </p>
                <JsonView value={q} />
                <span className="text-xs text-muted-foreground tabular">{state.ai1.response?.latencyMs} мс</span>
              </>
            )}
          </Step>
          <Step index={3} title="AI-проверка № 2" subtitle={`маршрут · ${modelLabel(drafts.routing.model)}`} status={state.ai2.status}>
            {state.ai2.error && <p className="text-sm text-destructive" role="alert">{state.ai2.error}</p>}
            {r && (
              <>
                <JsonView value={r} />
                <span className="text-xs text-muted-foreground tabular">{state.ai2.response?.latencyMs} мс</span>
              </>
            )}
          </Step>
          <Step
            index={4}
            title="Итог"
            subtitle="маршрут заявки"
            status={!finished ? 'idle' : r ? 'passed' : failedAt ? (state.ai1.status === 'error' || state.ai2.status === 'error' ? 'error' : 'failed') : 'skipped'}
          >
            {finished && r && (
              <p className="text-sm">
                Будет создана заявка с маршрутом <span className="font-medium">«{destinationMeta[r.destination].label}»</span>.
              </p>
            )}
            {finished && !r && failedAt && <p className="text-sm">Обработка остановлена на этапе «{failedAt}». Заявка не будет создана.</p>}
          </Step>
        </ol>
      </section>
    </div>
  )
}
