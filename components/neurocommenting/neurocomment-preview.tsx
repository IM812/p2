'use client'

import { useState } from 'react'
import { FlaskConicalIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { Section } from '@/components/shared/page-header'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage } from '@/lib/api/hooks'
import type { NeurocommentTrial } from '@/lib/neurocomment'
import { useCampaign } from './campaign-context'
import { Score } from './nc-shared'
import type { SettingsDraft } from './neurocomment-settings-form'

export function NeurocommentPreview({ draft }: { draft: SettingsDraft }) {
  const [post, setPost] = useState('')
  const [result, setResult] = useState<NeurocommentTrial | { error: string } | null>(null)
  const [pending, setPending] = useState(false)
  const { id: campaignId } = useCampaign()

  async function run() {
    setPending(true)
    setResult(null)
    try {
      setResult(
        await api.previewNeurocomment({
          campaignId,
          post,
          settings: {
            profile: draft.profile,
            prompt: draft.prompt,
            model: draft.model,
            minQuality: draft.minQuality,
            minRelevance: draft.minRelevance,
            variantsCount: draft.variantsCount,
          },
        }),
      )
    } catch (err) {
      setResult({ error: errorMessage(err) })
    } finally {
      setPending(false)
    }
  }

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <FlaskConicalIcon aria-hidden className="size-4 text-muted-foreground" />
          Пробный прогон
        </span>
      }
      description="Анализ, генерация и проверка с текущими, в том числе несохранёнными, настройками"
    >
      <div className="flex flex-col gap-3 p-4">
        <Field>
          <FieldLabel htmlFor="nc-trial-post">Текст поста</FieldLabel>
          <Textarea id="nc-trial-post" rows={5} value={post} onChange={(e) => setPost(e.target.value)} placeholder="Вставьте пост из канала, который хотите проверить" />
          <FieldDescription>Ничего не сохраняется и не публикуется.</FieldDescription>
        </Field>
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={run} disabled={pending || post.trim().length < 10}>
          {pending ? <Spinner data-icon="inline-start" /> : <FlaskConicalIcon data-icon="inline-start" />}
          {pending ? 'Прогон…' : 'Запустить'}
        </Button>
      </div>
      {result && (
        <div aria-live="polite" className="flex flex-col border-t">
          {'error' in result ? (
            <p className="px-4 py-3 text-sm text-destructive">{result.error}</p>
          ) : (
            <>
              <div className="flex flex-col gap-1.5 border-b px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">Релевантность</span>
                  <Score value={result.analysis.relevance} threshold={draft.minRelevance} label="Релевантность" />
                </div>
                <StatusBadge
                  className="self-start"
                  meta={result.passed ? { label: 'Прошёл бы фильтр', tone: 'success' } : { label: 'Был бы отфильтрован', tone: 'neutral' }}
                />
                <p className="text-xs text-muted-foreground text-pretty">{result.analysis.reason}</p>
              </div>
              {result.variants.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted-foreground">Нейросеть решила не комментировать этот пост.</p>
              ) : (
                <ul className="flex flex-col divide-y">
                  {result.variants.map((v, i) => (
                    <li key={i} className="flex flex-col gap-1.5 px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-muted-foreground">{v.angle || `Вариант ${i + 1}`}</span>
                        <Score value={v.quality?.score ?? null} threshold={draft.minQuality} label="Качество" />
                      </div>
                      <p className="text-sm leading-relaxed whitespace-pre-wrap text-pretty">{v.text}</p>
                      {v.quality?.issues.length ? (
                        <ul className="flex flex-col gap-0.5 text-xs text-warning">
                          {v.quality.issues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </Section>
  )
}
