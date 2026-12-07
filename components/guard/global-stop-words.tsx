'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useGlobalStopWords } from '@/lib/api/hooks'
import type { GlobalStopWords } from '@/lib/api/guard'
import { formatNumber } from '@/lib/format'

const toList = (text: string) => [...new Set(text.split(/[\n,]/).map((v) => v.trim().toLowerCase()).filter(Boolean))]

function Editor({ data }: { data: GlobalStopWords }) {
  const [word, setWord] = useState(data.word.join('\n'))
  const [substring, setSubstring] = useState(data.substring.join('\n'))
  const [saving, setSaving] = useState(false)
  const words = toList(word)
  const parts = toList(substring)
  const dirty = words.join('\n') !== data.word.join('\n') || parts.join('\n') !== data.substring.join('\n')

  async function save() {
    setSaving(true)
    try {
      const next = await api.setGlobalStopWords({ word: words, substring: parts })
      await revalidate('global-stop-words')
      setWord(next.word.join('\n'))
      setSubstring(next.substring.join('\n'))
      toast.success('Общие стоп-слова сохранены', { description: `Действуют в ${next.categoriesUsing} из ${next.categoriesTotal} категорий` })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section
      title="Общие стоп-слова"
      description={`Проверяются раньше правил категории во всех категориях, где они включены (сейчас ${data.categoriesUsing} из ${data.categoriesTotal}). Отключить для отдельной категории можно в её общих настройках.`}
    >
      <div className="flex flex-col gap-4 p-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="gsw-word">Целым словом · {formatNumber(words.length)}</FieldLabel>
            <Textarea id="gsw-word" rows={14} value={word} onChange={(e) => setWord(e.target.value)} placeholder={'вакансия\nподработка\nпродам'} className="font-mono text-xs" />
            <FieldDescription>«продам» отсеет «Продам диван», но не «продамся». По одному на строку или через запятую.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="gsw-sub">Частью слова · {formatNumber(parts.length)}</FieldLabel>
            <Textarea id="gsw-sub" rows={14} value={substring} onChange={(e) => setSubstring(e.target.value)} placeholder={'+7\n89\nwa.me\nbit.ly'} className="font-mono text-xs" />
            <FieldDescription>Срабатывает в любом месте текста: «+7» и «89» ловят объявления с номером телефона, «wa.me» — ссылки на WhatsApp.</FieldDescription>
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={save} disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setWord(data.word.join('\n'))
                setSubstring(data.substring.join('\n'))
              }}
            >
              Отменить изменения
            </Button>
          )}
        </div>
      </div>
    </Section>
  )
}

export function GlobalStopWordsEditor() {
  const { data, error, mutate } = useGlobalStopWords()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return <Editor key={`${data.word.length}-${data.substring.length}`} data={data} />
}
