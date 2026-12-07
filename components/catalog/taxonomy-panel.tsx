'use client'

import { useState } from 'react'
import { SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useChatTaxonomy } from '@/lib/api/hooks'
import type { ChatTaxonomy } from '@/lib/api/engagement'
import { formatNumber } from '@/lib/format'

const toLines = (s: string) =>
  s
    .split(/[\n;]+/)
    .map((x) => x.trim())
    .filter(Boolean)

function VocabularyEditor({ taxonomy }: { taxonomy: ChatTaxonomy }) {
  const [tags, setTags] = useState(taxonomy.tags.map((t) => t.name).join('\n'))
  const [regions, setRegions] = useState(taxonomy.regions.map((r) => r.name).join('\n'))
  const [saving, setSaving] = useState(false)
  const removed = [
    ...taxonomy.tags.filter((t) => t.chats > 0 && !toLines(tags).some((n) => n.toLowerCase() === t.name.toLowerCase())),
    ...taxonomy.regions.filter((r) => r.chats > 0 && !toLines(regions).some((n) => n.toLowerCase() === r.name.toLowerCase())),
  ]

  async function save() {
    setSaving(true)
    try {
      const next = await api.setChatTaxonomy({ tags: toLines(tags), regions: toLines(regions) })
      await revalidate('chat-taxonomy', 'catalog')
      toast.success(`Сохранено: тегов ${next.tags.length}, регионов ${next.regions.length}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section
      title="Списки"
      description="AI выбирает только из этих значений — по одному на строку. Можно вставить списки из старой системы целиком."
      actions={
        <Button size="sm" onClick={save} disabled={saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить списки
        </Button>
      }
    >
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="tax-tags">Теги · {toLines(tags).length}</FieldLabel>
          <Textarea id="tax-tags" rows={12} value={tags} onChange={(e) => setTags(e.target.value)} placeholder={'Строительство\nРемонт квартир\nНедвижимость'} />
        </Field>
        <Field>
          <FieldLabel htmlFor="tax-regions">Регионы · {toLines(regions).length}</FieldLabel>
          <Textarea id="tax-regions" rows={12} value={regions} onChange={(e) => setRegions(e.target.value)} placeholder={'Москва\nРостов-на-Дону\nКраснодар'} />
        </Field>
        {removed.length > 0 && (
          <p className="text-xs text-destructive md:col-span-2">
            При сохранении снимутся с чатов: {removed.map((x) => `${x.name} (${x.chats})`).join(', ')}
          </p>
        )}
      </div>
    </Section>
  )
}

function TaggingRun({ taxonomy }: { taxonomy: ChatTaxonomy }) {
  const [onlyUntagged, setOnlyUntagged] = useState(true)
  const [running, setRunning] = useState(false)
  const untagged = taxonomy.totalChats - taxonomy.taggedChats
  const empty = !taxonomy.tags.length && !taxonomy.regions.length

  async function run() {
    setRunning(true)
    try {
      const r = await api.tagCatalogChats({ onlyUntagged, limit: 200 })
      await revalidate('chat-taxonomy', 'catalog')
      if (r.failed) toast.error(`Размечено ${r.tagged}, ошибок ${r.failed}`, { description: r.errors[0] })
      else toast.success(`Размечено чатов: ${r.tagged}`, { description: r.remaining ? `Осталось без разметки: ${r.remaining} — запустите ещё раз` : undefined })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setRunning(false)
    }
  }

  return (
    <Section title="Разметка AI" description="По названию, описанию и последним сообщениям чата. Ручные теги AI не трогает.">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
        <p className="flex-1 text-sm">
          Размечено {formatNumber(taxonomy.taggedChats)} из {formatNumber(taxonomy.totalChats)}
          {untagged > 0 && <span className="text-muted-foreground"> · без разметки {formatNumber(untagged)}</span>}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={onlyUntagged} onCheckedChange={(v) => setOnlyUntagged(!!v)} />
          Только неразмеченные
        </label>
        <Button onClick={run} disabled={running || empty || !taxonomy.totalChats}>
          {running ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
          {running ? 'Размечаю до 200 чатов…' : 'Разметить'}
        </Button>
      </div>
      {empty && <FieldDescription className="px-4 pb-4">Сначала заполните и сохраните списки тегов и регионов.</FieldDescription>}
    </Section>
  )
}

export function TaxonomyPanel() {
  const { data, error, mutate } = useChatTaxonomy()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-64 w-full" />
  return (
    <div className="flex flex-col gap-4">
      <TaggingRun taxonomy={data} />
      <VocabularyEditor key={`${data.tags.length}:${data.regions.length}`} taxonomy={data} />
    </div>
  )
}
