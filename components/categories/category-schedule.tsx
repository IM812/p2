'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import { describeSchedule, isTime, WEEKDAYS } from '@/lib/category-settings'
import type { CategorySchedule } from '@/lib/types'

export function CategoryScheduleSection({ category }: { category: CategoryView }) {
  const [draft, setDraft] = useState<CategorySchedule>(category.schedule)
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(category.schedule)
  const invalid = draft.enabled && (!isTime(draft.from) || !isTime(draft.to) || draft.days.length === 0)
  const set = <K extends keyof CategorySchedule>(k: K, v: CategorySchedule[K]) => setDraft((d) => ({ ...d, [k]: v }))

  async function save() {
    setSaving(true)
    try {
      await api.updateCategory(category.id, { schedule: draft })
      await revalidate('category', 'category-changes')
      toast.success('Расписание сохранено', { description: describeSchedule(draft) })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section title="Расписание работы" description="Время — в часовом поясе пространства из настроек." actions={<span className="text-xs text-muted-foreground">{describeSchedule(category.schedule)}</span>}>
      <div className="flex flex-col gap-4 p-4">
        <Field orientation="horizontal">
          <Switch id="sch-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="sch-enabled">Работать по расписанию</FieldLabel>
            <FieldDescription>Выключено — категория работает круглосуточно.</FieldDescription>
          </div>
        </Field>

        {draft.enabled && (
          <>
            <Field>
              <FieldLabel>Дни</FieldLabel>
              <ToggleGroup
                multiple
                value={draft.days.map(String)}
                onValueChange={(v) => set('days', v.map(Number).sort())}
                variant="outline"
                size="sm"
                spacing={0}
                aria-label="Рабочие дни"
              >
                {WEEKDAYS.map((d) => (
                  <ToggleGroupItem key={d.value} value={String(d.value)} className="px-3">
                    {d.short}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {draft.days.length === 0 && <FieldDescription className="text-destructive">Выберите хотя бы один день</FieldDescription>}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="sch-from">С</FieldLabel>
                <Input id="sch-from" type="time" value={draft.from} onChange={(e) => set('from', e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="sch-to">До</FieldLabel>
                <Input id="sch-to" type="time" value={draft.to} onChange={(e) => set('to', e.target.value)} />
              </Field>
            </div>
            {draft.from > draft.to && <p className="text-xs text-muted-foreground">Окно через полночь: относится к дню, в который начинается.</p>}
            <Field>
              <FieldLabel>Вне расписания</FieldLabel>
              <ToggleGroup value={[draft.outside]} onValueChange={(v) => v[0] && set('outside', v[0] as CategorySchedule['outside'])} variant="outline" size="sm" spacing={0} aria-label="Что делать вне расписания">
                <ToggleGroupItem value="defer" className="px-3">
                  Ответы ждут
                </ToggleGroupItem>
                <ToggleGroupItem value="skip" className="px-3">
                  Не обрабатывать
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {draft.outside === 'defer'
                  ? 'Заявки создаются и уходят в бот сразу, а аккаунты пишут авторам, ведут переписку и провоцируют только в рабочее время.'
                  : 'Сообщения вне окна отсеиваются без AI-проверки — заявки по ним не создаются.'}
              </FieldDescription>
            </Field>
          </>
        )}

        <div className="flex items-center gap-2">
          <Button onClick={save} disabled={!dirty || saving || invalid}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить расписание
          </Button>
          {dirty && (
            <Button variant="ghost" onClick={() => setDraft(category.schedule)}>
              Отменить
            </Button>
          )}
        </div>
      </div>
    </Section>
  )
}
