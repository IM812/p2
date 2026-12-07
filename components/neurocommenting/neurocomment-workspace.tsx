'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeftIcon, CheckIcon, ExternalLinkIcon, PencilIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useNeurocomment, useNeurocommentItem } from '@/lib/api/hooks'
import { useCampaign } from './campaign-context'
import { formatDateTime } from '@/lib/format'
import { neurocommentStatusMeta, rejectReasonLabel } from '@/lib/labels'
import type { NeurocommentDetail, NeurocommentStatus, NeurocommentVariant, QualityCheck } from '@/lib/neurocomment'
import { cn } from '@/lib/utils'
import { EventList, Score } from './nc-shared'

const BUSY: NeurocommentStatus[] = ['analyzing', 'generating', 'generated', 'sending']
const EDITABLE: NeurocommentStatus[] = ['awaiting_approval', 'generated', 'failed', 'rejected', 'approved']
const APPROVABLE: NeurocommentStatus[] = ['awaiting_approval', 'generated', 'failed', 'rejected']
const REJECTABLE: NeurocommentStatus[] = ['found', 'relevant', 'awaiting_generation', 'awaiting_approval', 'approved', 'failed']

const CRITERIA: { key: keyof Omit<QualityCheck, 'score' | 'passed' | 'issues'>; label: string }[] = [
  { key: 'context', label: 'Контекст' },
  { key: 'naturalness', label: 'Естественность' },
  { key: 'repetition', label: 'Оригинальность' },
  { key: 'factual', label: 'Достоверность' },
  { key: 'promotional', label: 'Без рекламы' },
  { key: 'style', label: 'Стиль' },
  { key: 'platform', label: 'Правила площадки' },
]

export function NeurocommentWorkspace({ id }: { id: string }) {
  const { data, error, mutate } = useNeurocommentItem(id)
  const { id: campaignId } = useCampaign()
  const { data: view } = useNeurocomment(campaignId)
  const [busy, setBusy] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState(false)

  async function run(key: string, fn: () => Promise<NeurocommentDetail>, success?: string) {
    setBusy(key)
    try {
      await mutate(await fn(), { revalidate: false })
      await revalidate('neurocomments', 'neurocomment', 'neurocomment-stats')
      if (success) toast.success(success)
    } catch (err) {
      toast.error(errorMessage(err))
      await mutate()
    } finally {
      setBusy(null)
    }
  }

  if (error && !data) {
    return (
      <PageBody>
        <BackLink />
        <ErrorState error={error} onRetry={() => mutate()} title="Не удалось загрузить публикацию" />
      </PageBody>
    )
  }
  if (!data) {
    return (
      <PageBody>
        <BackLink />
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <Skeleton className="h-96 w-full rounded-xl" />
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      </PageBody>
    )
  }

  const s = data.status
  const processing = BUSY.includes(s) || busy === 'regenerate'
  const minRelevance = view?.settings.minRelevance
  const minQuality = view?.settings.minQuality
  const postUrl = data.channelUsername ? `https://t.me/${data.channelUsername}/${data.postId}` : null
  const commentUrl = data.channelUsername && data.telegramMessageId ? `https://t.me/${data.channelUsername}/${data.postId}?comment=${data.telegramMessageId}` : null
  const selected = data.variants.find((v) => v.id === data.selectedVariantId) ?? null
  const rounds = [...new Set(data.variants.map((v) => v.round))]

  return (
    <PageBody>
      <BackLink />

      <div className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-3 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge meta={neurocommentStatusMeta[s]} />
            {data.needsReview && s === 'awaiting_approval' && <StatusBadge meta={{ label: 'Нужна ручная проверка', tone: 'warning' }} />}
            <h2 className="truncate text-sm font-medium">{data.channelTitle}</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            {statusLine(data)}
            {data.status === 'rejected' && data.rejectReason ? ` · ${rejectReasonLabel[data.rejectReason]}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {REJECTABLE.includes(s) && (
            <Button variant="outline" size="sm" disabled={!!busy || processing} onClick={() => setRejecting(true)}>
              <XIcon data-icon="inline-start" />
              Отклонить
            </Button>
          )}
          {(s === 'rejected' || s === 'failed') && (
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run('requeue-analysis', () => api.requeueNeurocomment(id, 'analysis'), 'Отправлено на повторный анализ')}>
              {busy === 'requeue-analysis' ? <Spinner data-icon="inline-start" /> : <RotateCcwIcon data-icon="inline-start" />}
              Повторить анализ
            </Button>
          )}
          {APPROVABLE.includes(s) && (
            <Button size="sm" disabled={!!busy || processing || !selected} onClick={() => run('approve', () => api.approveNeurocomment(id, { variantId: selected?.id }), 'Одобрено — комментарий в очереди публикации')}>
              {busy === 'approve' ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
              {s === 'failed' ? 'Опубликовать повторно' : 'Одобрить выбранный'}
            </Button>
          )}
          {commentUrl && (
            <Button size="sm" variant="outline" render={<a href={commentUrl} target="_blank" rel="noreferrer" />} nativeButton={false}>
              <ExternalLinkIcon data-icon="inline-start" />
              Комментарий в Telegram
            </Button>
          )}
        </div>
      </div>

      {data.error && s !== 'sent' && (
        <p className={cn('rounded-lg border px-3 py-2 text-sm', s === 'failed' ? 'border-destructive/30 bg-danger-soft text-destructive' : 'bg-muted/40 text-muted-foreground')}>{data.error}</p>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section
            title="Исходная публикация"
            description={data.postAt ? `Опубликована ${formatDateTime(data.postAt)}` : undefined}
            actions={
              postUrl && (
                <Button size="sm" variant="ghost" render={<a href={postUrl} target="_blank" rel="noreferrer" />} nativeButton={false}>
                  <ExternalLinkIcon data-icon="inline-start" />
                  Открыть
                </Button>
              )
            }
          >
            <p className="max-h-96 overflow-y-auto px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap text-pretty">{data.postText}</p>
          </Section>

          <Section title="Анализ релевантности" actions={<Score value={data.relevanceScore} threshold={minRelevance} label="Релевантность" />}>
            {data.analysis ? (
              <div className="flex flex-col gap-3 px-4 py-3">
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Соответствие тематике</dt>
                    <dd>
                      <Score value={data.analysis.topicMatch} />
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-muted-foreground">Интерес аудитории</dt>
                    <dd>
                      <Score value={data.analysis.audienceInterest} />
                    </dd>
                  </div>
                  <Flag label="Можно участвовать" ok={data.analysis.canEngage} />
                  <Flag label="Подходит для комментария" ok={data.analysis.suitable} />
                  <Flag label="Без спама и нежелательного" ok={!data.analysis.spam} />
                  {minRelevance !== undefined && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-muted-foreground">Порог</dt>
                      <dd className="text-sm tabular-nums">{minRelevance}</dd>
                    </div>
                  )}
                </dl>
                <div className="flex flex-col gap-1 border-t pt-3 text-sm">
                  <p className="font-medium text-pretty">{data.analysis.summary}</p>
                  <p className="text-muted-foreground text-pretty">{data.analysis.reason}</p>
                </div>
              </div>
            ) : (
              <p className="px-4 py-3 text-sm text-muted-foreground">{s === 'found' || s === 'analyzing' ? 'Анализ выполняется в фоне, результат появится автоматически.' : 'Анализ не проводился.'}</p>
            )}
          </Section>

          <Section title="Обсуждение под постом" description={data.discussion.length ? `${data.discussion.length} комментариев учтено при генерации` : undefined}>
            {data.discussion.length ? (
              <ol className="flex max-h-72 flex-col divide-y overflow-y-auto">
                {data.discussion.map((c, i) => (
                  <li key={i} className="px-4 py-2 text-sm text-pretty">
                    {c}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="px-4 py-3 text-sm text-muted-foreground">Комментариев не было на момент генерации, либо анализ обсуждения выключен в настройках.</p>
            )}
          </Section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Section
            title="Варианты комментария"
            description={
              data.variants.length
                ? `Выбранный вариант будет опубликован после одобрения${data.regenerations ? ` · перегенераций: ${data.regenerations}` : ''}`
                : undefined
            }
          >
            {processing && (
              <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground" aria-live="polite">
                <Spinner />
                {s === 'analyzing' ? 'Анализ публикации…' : s === 'sending' ? 'Публикация комментария…' : 'Генерация и проверка качества…'}
              </div>
            )}
            {data.variants.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {s === 'rejected' && (data.rejectReason === 'relevance' || data.rejectReason === 'unsuitable' || data.rejectReason === 'spam')
                  ? 'Публикация не прошла фильтр, поэтому комментарий не генерировался. Можно сгенерировать вручную.'
                  : ['found', 'analyzing', 'relevant', 'awaiting_generation', 'generating'].includes(s)
                    ? 'Варианты появятся после генерации.'
                    : 'Вариантов нет.'}
              </p>
            ) : (
              <div className="flex flex-col">
                {rounds.map((round) => (
                  <div key={round} className="flex flex-col">
                    {rounds.length > 1 && (
                      <p className="border-b bg-muted/30 px-4 py-1.5 text-xs font-medium text-muted-foreground">
                        {round === rounds[0] ? 'Последняя генерация' : `Генерация ${round + 1}`}
                      </p>
                    )}
                    <ul className="flex flex-col divide-y border-b last:border-b-0">
                      {data.variants
                        .filter((v) => v.round === round)
                        .map((v) => (
                          <VariantRow
                            key={v.id}
                            variant={v}
                            selected={v.id === data.selectedVariantId}
                            minQuality={minQuality}
                            disabled={!EDITABLE.includes(s) || !!busy || processing}
                            onSelect={() => run(`select-${v.id}`, () => api.selectNeurocommentVariant(id, v.id))}
                            onSave={(text) => run(`edit-${v.id}`, () => api.editNeurocommentVariant(id, v.id, text), 'Изменения сохранены и проверены')}
                            saving={busy === `edit-${v.id}`}
                          />
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            {s !== 'sent' && s !== 'sending' && (
              <RegeneratePanel
                disabled={!!busy || BUSY.includes(s) || s === 'found' || s === 'analyzing'}
                pending={busy === 'regenerate'}
                hasVariants={data.variants.length > 0}
                onRun={(instructions) => run('regenerate', () => api.regenerateNeurocomment(id, { instructions }), 'Новые варианты готовы')}
              />
            )}
          </Section>

          <Section title="История обработки">
            {data.events.length ? <EventList events={data.events} /> : <p className="px-4 py-3 text-sm text-muted-foreground">Операций пока нет.</p>}
          </Section>
        </div>
      </div>

      <RejectDialog
        open={rejecting}
        onOpenChange={setRejecting}
        pending={busy === 'reject'}
        onConfirm={async (reason) => {
          await run('reject', () => api.rejectNeurocomment(id, { reason }), 'Публикация отклонена')
          setRejecting(false)
        }}
      />
    </PageBody>
  )
}

function statusLine(d: NeurocommentDetail) {
  const found = `Найдено ${formatDateTime(d.createdAt)}`
  if (d.status === 'sent' && d.sentAt) return `${found} · опубликовано ${formatDateTime(d.sentAt)}${d.accountName ? ` от ${d.accountName}` : ''}`
  if (d.status === 'approved') {
    const by = d.approvedBy === 'rules' ? 'правилами автоматического режима' : 'оператором'
    return `${found} · одобрено ${by}, публикация не раньше ${formatDateTime(d.scheduledAt)}`
  }
  return found
}

function BackLink() {
  const { base } = useCampaign()
  return (
    <Link href={`${base}/queue`} className="inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeftIcon aria-hidden className="size-4" />
      Очередь
    </Link>
  )
}

function Flag({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('text-sm font-medium', ok ? 'text-success' : 'text-destructive')}>{ok ? 'Да' : 'Нет'}</dd>
    </div>
  )
}

function VariantRow({
  variant: v,
  selected,
  minQuality,
  disabled,
  onSelect,
  onSave,
  saving,
}: {
  variant: NeurocommentVariant
  selected: boolean
  minQuality?: number
  disabled: boolean
  onSelect: () => void
  onSave: (text: string) => void
  saving: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(v.text)
  const [details, setDetails] = useState(false)

  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3', selected && 'bg-accent/40')}>
      <div className="flex items-start gap-3">
        <input
          type="radio"
          name="variant"
          checked={selected}
          disabled={disabled}
          onChange={onSelect}
          aria-label={`Выбрать вариант «${v.angle || v.text.slice(0, 30)}»`}
          className="mt-1 size-4 shrink-0 accent-primary"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {v.angle && <span className="text-xs font-medium text-muted-foreground">{v.angle}</span>}
            {v.edited && <StatusBadge meta={{ label: 'Отредактирован', tone: 'neutral' }} />}
            {v.passed === true && <StatusBadge meta={{ label: 'Прошёл проверку', tone: 'success' }} />}
            {v.passed === false && <StatusBadge meta={{ label: 'Не прошёл проверку', tone: 'warning' }} />}
            {v.passed === null && <StatusBadge meta={{ label: 'Не проверен', tone: 'neutral' }} />}
            <span className="ml-auto">
              <Score value={v.qualityScore} threshold={minQuality} label="Качество" />
            </span>
          </div>
          {editing ? (
            <div className="flex flex-col gap-2">
              <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} aria-label="Текст комментария" className="bg-background" />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={saving || draft.trim().length < 2 || draft.trim() === v.text}
                  onClick={() => {
                    onSave(draft.trim())
                    setEditing(false)
                  }}
                >
                  {saving && <Spinner data-icon="inline-start" />}
                  Сохранить и проверить
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setDraft(v.text)
                    setEditing(false)
                  }}
                >
                  Отмена
                </Button>
                <span className="ml-auto text-xs tabular-nums text-muted-foreground">{draft.trim().length} симв.</span>
              </div>
            </div>
          ) : (
            <p className="text-sm leading-relaxed whitespace-pre-wrap text-pretty">{v.text}</p>
          )}
          {v.quality && v.quality.issues.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-xs text-warning">
              {v.quality.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-1">
            {!editing && (
              <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setEditing(true)}>
                <PencilIcon data-icon="inline-start" />
                Редактировать
              </Button>
            )}
            {v.quality && (
              <Button size="xs" variant="ghost" onClick={() => setDetails((d) => !d)} aria-expanded={details}>
                {details ? 'Скрыть оценки' : 'Оценки по критериям'}
              </Button>
            )}
          </div>
          {details && v.quality && (
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-md border bg-background px-3 py-2 sm:grid-cols-2">
              {CRITERIA.map((c) => (
                <div key={c.key} className="flex items-center justify-between gap-2 text-xs">
                  <dt className="text-muted-foreground">{c.label}</dt>
                  <dd>
                    <Score value={v.quality![c.key]} threshold={50} label={c.label} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {v.edited && v.originalText && details && (
            <p className="text-xs text-muted-foreground">
              Исходный текст: <span className="italic">{v.originalText}</span>
            </p>
          )}
        </div>
      </div>
    </li>
  )
}

function RegeneratePanel({ disabled, pending, hasVariants, onRun }: { disabled: boolean; pending: boolean; hasVariants: boolean; onRun: (instructions: string) => void }) {
  const [instructions, setInstructions] = useState('')
  return (
    <form
      className="flex flex-col gap-2 border-t bg-muted/20 px-4 py-3 sm:flex-row sm:items-center"
      onSubmit={(e) => {
        e.preventDefault()
        onRun(instructions)
      }}
    >
      <Input
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        placeholder="Указание к генерации, например: короче и с вопросом"
        aria-label="Указание к генерации"
        className="h-8 flex-1 bg-background text-sm"
        maxLength={1000}
      />
      <Button type="submit" size="sm" variant="outline" disabled={disabled}>
        {pending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
        {hasVariants ? 'Перегенерировать' : 'Сгенерировать'}
      </Button>
    </form>
  )
}

function RejectDialog({ open, onOpenChange, pending, onConfirm }: { open: boolean; onOpenChange: (o: boolean) => void; pending: boolean; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Отклонить публикацию</DialogTitle>
          <DialogDescription>Комментарий не будет опубликован. Решение можно пересмотреть позже.</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="nc-reject-reason">Причина</FieldLabel>
          <Textarea id="nc-reject-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          <FieldDescription>Необязательно. Сохраняется в истории обработки.</FieldDescription>
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button variant="destructive" disabled={pending} onClick={() => onConfirm(reason.trim())}>
            {pending && <Spinner data-icon="inline-start" />}
            Отклонить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
