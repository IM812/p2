'use client'

import { useState } from 'react'
import { LayersIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Section } from '@/components/shared/page-header'
import { ModelPicker } from '@/components/shared/model-picker'
import { api, errorMessage, revalidate, useSettings } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import { AI_TASKS, type AiTask, type TaskModels } from '@/lib/ai-tasks'

const same = (a: TaskModels, b: TaskModels) => AI_TASKS.every((t) => (a[t.id] ?? '') === (b[t.id] ?? ''))

export function TaskModelsForm() {
  const { data: settings } = useSettings()
  const saved = settings?.taskModels ?? {}
  const [draft, setDraft] = useState<TaskModels | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const current = draft ?? saved
  const dirty = draft !== null && !same(draft, saved)
  const recommended = Object.fromEntries(AI_TASKS.map((t) => [t.id, t.recommended])) as TaskModels

  const set = (task: AiTask, model: string) => setDraft({ ...current, [task]: model })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await api.updateSettings({ taskModels: current })
      await revalidate('settings', 'system')
      setDraft(null)
      toast.success('Модели по задачам сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setError(err.message)
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
          Модели по задачам
        </span>
      }
      description="Дешёвая модель для массовой оценки и проверок, сильнее — для текстов. Модель, заданная в категории или кампании, важнее."
    >
      <form onSubmit={save} noValidate>
        <FieldGroup className="p-4">
          {AI_TASKS.map((t) => (
            <Field key={t.id}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor={`tm-${t.id}`}>{t.label}</FieldLabel>
                {current[t.id] && (
                  <Button type="button" variant="ghost" size="xs" onClick={() => set(t.id, '')}>
                    Сбросить
                  </Button>
                )}
              </div>
              {settings ? (
                <ModelPicker
                  id={`tm-${t.id}`}
                  value={current[t.id] ?? ''}
                  onChange={(v) => set(t.id, v)}
                  placeholder={`Как по умолчанию: ${settings.defaultModel}`}
                />
              ) : (
                <Skeleton className="h-9 w-full" />
              )}
              <FieldDescription>
                {t.description} Рекомендуем: <span className="font-mono">{t.recommended}</span>.
              </FieldDescription>
            </Field>
          ))}
          {error && <FieldError>{error}</FieldError>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="sm" disabled={saving || same(current, recommended)} onClick={() => setDraft(recommended)}>
              Подставить рекомендованные
            </Button>
            <Button type="submit" size="sm" disabled={!dirty || saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
          </div>
        </FieldGroup>
      </form>
    </Section>
  )
}
