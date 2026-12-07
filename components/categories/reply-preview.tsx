'use client'

import { useState } from 'react'
import { SparklesIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { api, errorMessage } from '@/lib/api/hooks'
import type { ReplyPreview as Preview, ReplyPreviewInput } from '@/lib/api/service'

interface Props {
  categoryId: string
  input: Omit<ReplyPreviewInput, 'message'>
  /** Who the reply is sent from, as the operator will see it. */
  senderLabel: string
}

/** Dry run of the reply with the current (even unsaved) settings — nothing is sent to Telegram. */
export function ReplyPreview({ categoryId, input, senderLabel }: Props) {
  const [ownText, setOwnText] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function run() {
    setLoading(true)
    setError(null)
    try {
      setPreview(await api.previewReply(categoryId, { ...input, message: ownText?.trim() || undefined }))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium">Пример ответа</p>
          <p className="text-xs text-muted-foreground text-pretty">
            {ownText === null ? 'На последней заявке категории' : 'На вашем тексте'} — с текущими настройками, даже несохранёнными. В Telegram ничего не уходит.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setOwnText((t) => (t === null ? '' : null))}>
            {ownText === null ? 'Свой текст' : 'Последняя заявка'}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={run} disabled={loading}>
            {loading ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" aria-hidden />}
            {preview ? 'Ещё вариант' : 'Сгенерировать'}
          </Button>
        </div>
      </div>

      {ownText !== null && (
        <Textarea
          rows={3}
          value={ownText}
          onChange={(e) => setOwnText(e.target.value)}
          placeholder="Например: Нужен сайт-визитка для стоматологии, кто возьмётся?"
          aria-label="Текст заявки для примера"
        />
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {preview && !error && (
        <div className="flex flex-col gap-3" aria-live="polite">
          <figure className="flex flex-col gap-1">
            <figcaption className="text-xs text-muted-foreground">
              {preview.sample.authorName} · {preview.sample.chatTitle}
            </figcaption>
            <blockquote className="line-clamp-4 max-w-[85%] self-start whitespace-pre-wrap rounded-lg rounded-bl-sm border bg-background px-3 py-2 text-sm leading-relaxed">
              {preview.sample.text}
            </blockquote>
          </figure>
          <figure className="flex flex-col items-end gap-1">
            <figcaption className="text-xs text-muted-foreground">
              {senderLabel}
              {input.mode === 'ai' && ` · ${(preview.latencyMs / 1000).toFixed(1)} с`}
            </figcaption>
            <p className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-sm bg-primary px-3 py-2 text-sm leading-relaxed text-primary-foreground">
              {preview.text}
            </p>
          </figure>
        </div>
      )}
    </div>
  )
}
