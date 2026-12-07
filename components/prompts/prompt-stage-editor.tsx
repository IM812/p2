'use client'

import { useMemo, useRef, useState } from 'react'
import { HistoryIcon, ListTreeIcon, PlayIcon, RotateCcwIcon, SaveIcon, WrapTextIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { Toggle } from '@/components/ui/toggle'
import { Section } from '@/components/shared/page-header'
import { JsonView } from '@/components/shared/primitives'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { runPromptTest, type QualificationOutput, type RoutingOutput } from '@/lib/api/prompt-test'
import type { CategoryView } from '@/lib/api/service'
import { diffLines } from '@/lib/diff'
import { formatDateTime } from '@/lib/format'
import { ModelPicker } from '@/components/shared/model-picker'
import { destinationMeta, modelLabel } from '@/lib/labels'
import type { PromptConfiguration, PromptVersion } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PromptTextarea, type PromptTextareaHandle } from './prompt-textarea'

export interface PromptDraft {
  systemPrompt: string
  model: string
  temperature: number
  minConfidence: number
}

export const draftFrom = (p: PromptConfiguration): PromptDraft => ({
  systemPrompt: p.systemPrompt,
  model: p.model,
  temperature: p.temperature,
  minConfidence: p.minConfidence,
})

export const isDirty = (p: PromptConfiguration, d: PromptDraft) =>
  p.systemPrompt !== d.systemPrompt || p.model !== d.model || p.temperature !== d.temperature || p.minConfidence !== d.minConfidence

export const STAGE_META = {
  qualification: {
    step: 'Этап 1',
    title: 'Квалификация сообщения',
    purpose: 'Решает, соответствует ли сообщение категории и нужно ли создавать заявку. Получает только сообщения, прошедшие фильтрацию по словам.',
    schema: { relevant: 'boolean', confidence: 'number (0–1)', reason: 'string' },
  },
  routing: {
    step: 'Этап 2',
    title: 'Определение маршрута',
    purpose: 'Определяет, куда направить заявку: в личные сообщения автору или в исходный чат. Получает только сообщения, прошедшие этап 1.',
    schema: { destination: '"private" | "chat"', reason: 'string' },
  },
} as const

const VARIABLES = [
  { token: '{category}', hint: 'Название категории' },
  { token: '{category_description}', hint: 'Описание категории' },
  { token: '{chat_title}', hint: 'Название чата' },
]

/** Заголовки разделов и нумерованные правила — для быстрой навигации по длинному промпту. */
function outline(text: string) {
  const items: { line: number; title: string; rules: number }[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (/^[^\d\-•].{2,80}:$/.test(line)) items.push({ line: i + 1, title: line.slice(0, -1), rules: 0 })
    else if (/^(\d+[.)]|[-•])\s/.test(line) && items.length) items[items.length - 1].rules++
  })
  return items
}

function DiffView({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => diffLines(before, after), [before, after])
  const changed = lines.filter((l) => l.kind !== 'same').length
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-muted-foreground">{changed === 0 ? 'Текст совпадает с текущим черновиком.' : `Изменено строк: ${changed}`}</span>
      <pre className="max-h-[50svh] overflow-auto rounded-md border bg-muted/40 py-2 font-mono text-xs leading-5">
        {lines.map((l, i) => (
          <div
            key={i}
            className={cn('px-3 whitespace-pre-wrap', l.kind === 'add' && 'bg-success-soft text-success', l.kind === 'remove' && 'bg-danger-soft text-destructive line-through decoration-destructive/40')}
          >
            <span aria-hidden className="mr-2 inline-block w-3 select-none">{l.kind === 'add' ? '+' : l.kind === 'remove' ? '−' : ' '}</span>
            <span className="sr-only">{l.kind === 'add' ? 'Добавлено: ' : l.kind === 'remove' ? 'Удалено: ' : ''}</span>
            {l.text || ' '}
          </div>
        ))}
      </pre>
    </div>
  )
}

function StageTest({ prompt, draft, category }: { prompt: PromptConfiguration; draft: PromptDraft; category: CategoryView }) {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState<{ output: unknown; latencyMs: number; model: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function run(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    setResult(null)
    try {
      const res = await runPromptTest<QualificationOutput | RoutingOutput>({
        stage: prompt.stage,
        systemPrompt: draft.systemPrompt,
        model: draft.model,
        temperature: draft.temperature,
        message,
        context: { categoryName: category.name, categoryDescription: category.description },
      })
      setResult(res)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  const q = prompt.stage === 'qualification' && result ? (result.output as QualificationOutput) : null
  const r = prompt.stage === 'routing' && result ? (result.output as RoutingOutput) : null

  return (
    <form onSubmit={run} className="flex flex-col gap-3 p-4">
      <Field>
        <FieldLabel htmlFor={`test-${prompt.id}`}>Сообщение для проверки этапа</FieldLabel>
        <Textarea id={`test-${prompt.id}`} rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Например: Ищу бригаду на ремонт ванной, пишите в лс" />
        <FieldDescription>Реальный вызов модели {modelLabel(draft.model)} через Vercel AI Gateway с текущим черновиком промпта. Фильтр по словам не применяется.</FieldDescription>
      </Field>
      <Button type="submit" variant="outline" size="sm" className="self-start" disabled={pending || !message.trim() || !draft.systemPrompt.trim()}>
        {pending ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
        {pending ? 'Модель отвечает…' : 'Запустить этап'}
      </Button>
      {error && <p className="rounded-md border border-destructive/25 bg-danger-soft p-3 text-sm text-destructive" role="alert">Ошибка выполнения: {error}</p>}
      {result && (
        <div className="flex flex-col gap-2" role="status">
          {q && (
            <p className="text-sm">
              Результат:{' '}
              <span className={cn('font-medium', q.relevant && q.confidence >= draft.minConfidence ? 'text-success' : 'text-warning')}>
                {q.relevant && q.confidence >= draft.minConfidence ? 'проходит квалификацию' : 'не проходит квалификацию'}
              </span>{' '}
              (уверенность {q.confidence.toFixed(2)}, порог {draft.minConfidence.toFixed(2)})
            </p>
          )}
          {r && (
            <p className="text-sm">
              Маршрут: <span className="font-medium">{destinationMeta[r.destination].label}</span>
            </p>
          )}
          <JsonView value={result.output} />
          <span className="text-xs text-muted-foreground tabular">{result.model} · {result.latencyMs} мс</span>
        </div>
      )}
    </form>
  )
}

export function PromptStageEditor({
  prompt,
  draft,
  onDraftChange,
  category,
}: {
  prompt: PromptConfiguration
  draft: PromptDraft
  onDraftChange: (d: PromptDraft) => void
  category: CategoryView
}) {
  const meta = STAGE_META[prompt.stage]
  const editorRef = useRef<PromptTextareaHandle>(null)
  const [softWrap, setSoftWrap] = useState(true)
  const [saveOpen, setSaveOpen] = useState(false)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [viewing, setViewing] = useState<PromptVersion | null>(null)
  const dirty = isDirty(prompt, draft)
  const sections = useMemo(() => outline(draft.systemPrompt), [draft.systemPrompt])
  const set = <K extends keyof PromptDraft>(k: K, v: PromptDraft[K]) => onDraftChange({ ...draft, [k]: v })

  async function save() {
    if (!draft.systemPrompt.trim()) {
      setFieldError('Системная инструкция не может быть пустой')
      setSaveOpen(false)
      return
    }
    setSaving(true)
    try {
      await api.savePromptVersion(prompt.id, { ...draft, note })
      await revalidate('prompts', 'category-changes')
      toast.success(`Сохранена версия ${prompt.currentVersion + 1}`)
      setSaveOpen(false)
      setNote('')
      setFieldError(null)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const versions = [...prompt.versions].reverse()

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 rounded-lg border border-primary/20 bg-accent/50 px-4 py-3">
        <span className="text-xs font-medium text-accent-foreground">{meta.step} из 2 · {meta.title}</span>
        <p className="text-sm text-pretty">{meta.purpose}</p>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section
            title={
              <span className="flex items-center gap-2">
                Системная инструкция
                <Badge variant="outline" className="font-mono">v{prompt.currentVersion}</Badge>
                {dirty && <Badge variant="secondary">Есть несохранённые изменения</Badge>}
              </span>
            }
            actions={
              <>
                <Toggle size="sm" pressed={softWrap} onPressedChange={setSoftWrap} aria-label="Перенос строк" title="Перенос строк (при выключении видна нумерация)">
                  <WrapTextIcon />
                </Toggle>
                {dirty && (
                  <Button size="sm" variant="ghost" onClick={() => { onDraftChange(draftFrom(prompt)); setFieldError(null) }}>
                    <RotateCcwIcon data-icon="inline-start" />
                    Отменить
                  </Button>
                )}
                <Button size="sm" disabled={!dirty} onClick={() => setSaveOpen(true)}>
                  <SaveIcon data-icon="inline-start" />
                  Сохранить версию
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-2 p-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>Вставить переменную:</span>
                {VARIABLES.map((v) => (
                  <Button key={v.token} type="button" size="xs" variant="outline" className="font-mono" title={v.hint} onClick={() => editorRef.current?.insert(v.token)}>
                    {v.token}
                  </Button>
                ))}
                <span className="ml-auto tabular">
                  {draft.systemPrompt.split('\n').length} строк · {draft.systemPrompt.length} символов
                </span>
              </div>
              <PromptTextarea
                ref={editorRef}
                id={`prompt-${prompt.id}`}
                value={draft.systemPrompt}
                onChange={(v) => { set('systemPrompt', v); if (fieldError) setFieldError(null) }}
                invalid={!!fieldError}
                softWrap={softWrap}
                describedBy={fieldError ? `prompt-${prompt.id}-error` : undefined}
              />
              {fieldError && <p id={`prompt-${prompt.id}-error`} className="text-sm text-destructive">{fieldError}</p>}
            </div>
          </Section>

          <Section title="Проверка этапа" description="Один этап на одном примере">
            <StageTest prompt={prompt} draft={draft} category={category} />
          </Section>
        </div>

        <div className="flex flex-col gap-4">
          {sections.length > 0 && (
            <Section title={<span className="flex items-center gap-1.5"><ListTreeIcon aria-hidden className="size-3.5 text-muted-foreground" />Структура</span>}>
              <ul className="flex flex-col py-1">
                {sections.map((s) => (
                  <li key={`${s.line}-${s.title}`}>
                    <button
                      type="button"
                      onClick={() => { setSoftWrap(false); requestAnimationFrame(() => editorRef.current?.goToLine(s.line)) }}
                      className="flex w-full items-baseline justify-between gap-2 px-4 py-1.5 text-left text-[13px] hover:bg-muted/60 focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <span className="line-clamp-1">{s.title}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular">{s.rules ? `${s.rules} пр.` : `стр. ${s.line}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section title="Модель и параметры">
            <FieldGroup className="gap-4 p-4">
              <Field>
                <FieldLabel htmlFor={`model-${prompt.id}`}>Модель</FieldLabel>
                <ModelPicker id={`model-${prompt.id}`} value={draft.model} onChange={(v) => set('model', v)} />
                <FieldDescription>Только для этого этапа этой категории. Проверьте на примере выше, затем сохраните версию.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`temp-${prompt.id}`}>Температура</FieldLabel>
                <Input id={`temp-${prompt.id}`} type="number" step={0.05} min={0} max={1} value={draft.temperature} onChange={(e) => set('temperature', Math.min(1, Math.max(0, Number(e.target.value))))} className="w-28" />
                <FieldDescription>0 — детерминированные ответы. Некоторые модели игнорируют параметр.</FieldDescription>
              </Field>
              {prompt.stage === 'qualification' ? (
                <Field>
                  <FieldLabel htmlFor={`conf-${prompt.id}`}>Порог уверенности</FieldLabel>
                  <Input id={`conf-${prompt.id}`} type="number" step={0.05} min={0} max={1} value={draft.minConfidence} onChange={(e) => set('minConfidence', Math.min(1, Math.max(0, Number(e.target.value))))} className="w-28" />
                  <FieldDescription>
                    Сообщение проходит, если <code className="font-mono">relevant = true</code> и <code className="font-mono">confidence ≥ {draft.minConfidence.toFixed(2)}</code>.
                  </FieldDescription>
                </Field>
              ) : (
                <Field>
                  <FieldLabel>Допустимые варианты</FieldLabel>
                  <ul className="flex flex-col gap-1 text-[13px]">
                    <li><code className="font-mono text-xs">private</code> — {destinationMeta.private.label}</li>
                    <li><code className="font-mono text-xs">chat</code> — {destinationMeta.chat.label}</li>
                  </ul>
                  <FieldDescription>Иные значения отклоняются схемой ответа.</FieldDescription>
                </Field>
              )}
            </FieldGroup>
          </Section>

          <Section title="Формат ответа" description="Контракт структурированного вывода">
            <div className="p-3">
              <JsonView value={meta.schema} className="text-[11px]" />
            </div>
          </Section>

          <Section title={<span className="flex items-center gap-1.5"><HistoryIcon aria-hidden className="size-3.5 text-muted-foreground" />История версий</span>}>
            <ul className="max-h-80 divide-y overflow-y-auto">
              {versions.map((v) => (
                <li key={v.version} className="flex items-start justify-between gap-2 px-4 py-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium">
                      v{v.version}
                      {v.version === prompt.currentVersion && <Badge variant="secondary" className="h-4 px-1 text-[10px]">текущая</Badge>}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{v.note}</span>
                    <span className="text-xs text-muted-foreground">{formatDateTime(v.savedAt)} · {v.author}</span>
                  </div>
                  <Button size="xs" variant="ghost" onClick={() => setViewing(v)}>Сравнить</Button>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </div>

      <Dialog open={saveOpen} onOpenChange={(o) => !saving && setSaveOpen(o)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Сохранить версию {prompt.currentVersion + 1}</DialogTitle>
            <DialogDescription>Новая версия сразу станет активной для категории «{category.name}». Предыдущие версии останутся в истории.</DialogDescription>
          </DialogHeader>
          <DiffView before={prompt.systemPrompt} after={draft.systemPrompt} />
          {(prompt.model !== draft.model || prompt.temperature !== draft.temperature || prompt.minConfidence !== draft.minConfidence) && (
            <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
              {prompt.model !== draft.model && <li>Модель: {modelLabel(prompt.model)} → {modelLabel(draft.model)}</li>}
              {prompt.temperature !== draft.temperature && <li>Температура: {prompt.temperature} → {draft.temperature}</li>}
              {prompt.minConfidence !== draft.minConfidence && <li>Порог уверенности: {prompt.minConfidence} → {draft.minConfidence}</li>}
            </ul>
          )}
          <Field>
            <FieldLabel htmlFor={`note-${prompt.id}`}>Комментарий к версии</FieldLabel>
            <Input id={`note-${prompt.id}`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Что изменилось и зачем" />
            <FieldDescription>Рекомендуем описать изменение — это упростит поиск нужной версии при откате.</FieldDescription>
          </Field>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setSaveOpen(false)}>Отмена</Button>
            <Button disabled={saving} onClick={save}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить версию
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Версия {viewing?.version} и текущий черновик</DialogTitle>
            <DialogDescription>
              {viewing && `${formatDateTime(viewing.savedAt)} · ${viewing.author} · ${modelLabel(viewing.model)}, t=${viewing.temperature}`}
            </DialogDescription>
          </DialogHeader>
          {viewing && <DiffView before={viewing.systemPrompt} after={draft.systemPrompt} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewing(null)}>Закрыть</Button>
            <Button
              disabled={!viewing || viewing.systemPrompt === draft.systemPrompt}
              onClick={() => {
                if (!viewing) return
                onDraftChange({ ...draft, systemPrompt: viewing.systemPrompt, model: viewing.model, temperature: viewing.temperature })
                setViewing(null)
                toast.info(`Текст версии ${viewing.version} загружен в черновик. Сохраните, чтобы применить.`)
              }}
            >
              <RotateCcwIcon data-icon="inline-start" />
              Загрузить в черновик
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
