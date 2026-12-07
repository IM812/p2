'use client'

import { useState } from 'react'
import { CheckIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import {
  GENERATION_PRINCIPLES,
  type NeurocommentBehavior,
  type NeurocommentProject,
  type NeurocommentSettings,
  type NeurocommentStyle,
  type NeurocommentView,
  STYLE_PRESETS,
} from '@/lib/neurocomment'
import { cn } from '@/lib/utils'
import { NeurocommentPreview } from './neurocomment-preview'

export type SettingsDraft = Pick<
  NeurocommentSettings,
  'mode' | 'profile' | 'prompt' | 'model' | 'minRelevance' | 'minQuality' | 'variantsCount' | 'maxRegenerations' | 'analyzeDiscussion' | 'minPostLength'
>

const toDraft = (s: NeurocommentSettings): SettingsDraft => ({
  mode: s.mode,
  profile: s.profile,
  prompt: s.prompt,
  model: s.model,
  minRelevance: s.minRelevance,
  minQuality: s.minQuality,
  variantsCount: s.variantsCount,
  maxRegenerations: s.maxRegenerations,
  analyzeDiscussion: s.analyzeDiscussion,
  minPostLength: s.minPostLength,
})

const PROJECT_FIELDS: { key: keyof NeurocommentProject; label: string; placeholder: string; rows?: number }[] = [
  { key: 'description', label: 'Описание проекта', placeholder: 'Чем занимается компания или продукт, который вы представляете', rows: 3 },
  { key: 'niche', label: 'Ниша бизнеса', placeholder: 'Например: B2B-логистика, онлайн-образование, косметология' },
  { key: 'directions', label: 'Основные направления', placeholder: 'Ключевые темы, в которых вы разбираетесь', rows: 2 },
  { key: 'audience', label: 'Целевая аудитория', placeholder: 'Кто ваши клиенты и что им важно', rows: 2 },
  { key: 'advantages', label: 'Ключевые преимущества', placeholder: 'Чем вы отличаетесь — используется только когда это уместно', rows: 2 },
  { key: 'extra', label: 'Дополнительная информация', placeholder: 'Факты о компании, на которые можно опираться', rows: 2 },
]

function Choice<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <ToggleGroup value={[value]} onValueChange={(v) => v[0] && onChange(v[0] as T)} variant="outline" size="sm" spacing={0} aria-label={label} className="flex-wrap">
      {options.map((o) => (
        <ToggleGroupItem key={o.value} value={o.value} className="px-3 text-xs">
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function NeurocommentSettingsForm({ view }: { view: NeurocommentView }) {
  const initial = toDraft(view.settings)
  const [draft, setDraft] = useState(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)

  function set<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) {
    setDraft((d) => ({ ...d, [key]: value }))
    setErrors((e) => ({ ...e, [key]: '' }))
  }
  const setProject = (key: keyof NeurocommentProject, value: string) => set('profile', { ...draft.profile, project: { ...draft.profile.project, [key]: value } })
  const setBehavior = <K extends keyof NeurocommentBehavior>(key: K, value: NeurocommentBehavior[K]) =>
    set('profile', { ...draft.profile, behavior: { ...draft.profile.behavior, [key]: value } })

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setErrors({})
    try {
      await api.updateNeurocomment(view.campaign.id, draft)
      await revalidate('neurocomment', 'neurocomment-campaigns')
      toast.success('Настройки сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
      if (err instanceof ServiceError && err.field) toast.error(err.message)
    } finally {
      setSaving(false)
    }
  }

  const num = (key: 'minRelevance' | 'minQuality' | 'variantsCount' | 'maxRegenerations' | 'minPostLength') => ({
    type: 'number' as const,
    inputMode: 'numeric' as const,
    value: Number.isFinite(draft[key]) ? String(draft[key]) : '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(key, e.target.value === '' ? Number.NaN : Number(e.target.value)),
    'aria-invalid': !!errors[key] || undefined,
  })

  const b = draft.profile.behavior
  const styles = [...STYLE_PRESETS, ...draft.profile.customStyles]

  return (
    <form onSubmit={save} className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <Section title="Режим публикации" description="Как одобряются комментарии перед отправкой">
          <div className="grid gap-2 p-4 sm:grid-cols-2" role="radiogroup" aria-label="Режим публикации">
            {(
              [
                { value: 'moderation', title: 'Модерация', text: 'ИИ находит посты, анализирует и пишет варианты. Каждый комментарий вы подтверждаете вручную.' },
                {
                  value: 'auto',
                  title: 'Автоматический',
                  text: 'Комментарий, прошедший фильтр релевантности и контроль качества, публикуется сам. Не прошедшие проверку уходят на ручную модерацию.',
                },
              ] as const
            ).map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={draft.mode === m.value}
                onClick={() => set('mode', m.value)}
                className={cn(
                  'flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-muted/50',
                  draft.mode === m.value && 'border-primary bg-accent/50 hover:bg-accent/50',
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <span aria-hidden className={cn('flex size-4 items-center justify-center rounded-full border', draft.mode === m.value && 'border-primary bg-primary text-primary-foreground')}>
                    {draft.mode === m.value && <CheckIcon className="size-3" />}
                  </span>
                  {m.title}
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">{m.text}</span>
              </button>
            ))}
          </div>
        </Section>

        <Section title="Тематика" description="О чём ваш проект: по этому описанию оценивается релевантность постов и пишутся комментарии">
          <FieldGroup className="grid gap-4 p-4 md:grid-cols-2">
            {PROJECT_FIELDS.map((f) => (
              <Field key={f.key} className={cn(f.key === 'description' && 'md:col-span-2')} data-invalid={!!errors[`project.${f.key}`] || undefined}>
                <FieldLabel htmlFor={`nc-p-${f.key}`}>{f.label}</FieldLabel>
                {f.rows ? (
                  <Textarea id={`nc-p-${f.key}`} rows={f.rows} placeholder={f.placeholder} value={draft.profile.project[f.key]} onChange={(e) => setProject(f.key, e.target.value)} />
                ) : (
                  <Input id={`nc-p-${f.key}`} placeholder={f.placeholder} value={draft.profile.project[f.key]} onChange={(e) => setProject(f.key, e.target.value)} />
                )}
                {errors[`project.${f.key}`] && <FieldError>{errors[`project.${f.key}`]}</FieldError>}
              </Field>
            ))}
          </FieldGroup>
        </Section>

        <Section title="Поведение ИИ" description="Стиль и манера комментариев">
          <FieldGroup className="p-4">
            <Field>
              <FieldLabel>Стиль общения</FieldLabel>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Стиль общения">
                {styles.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={b.styleId === s.id}
                    onClick={() => setBehavior('styleId', s.id)}
                    className={cn(
                      'flex flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted/50',
                      b.styleId === s.id && 'border-primary bg-accent/50 hover:bg-accent/50',
                    )}
                  >
                    <span className="text-sm font-medium">
                      {s.name}
                      {s.id.startsWith('custom-') && <span className="ml-1.5 text-xs font-normal text-muted-foreground">свой</span>}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{s.instructions}</span>
                  </button>
                ))}
              </div>
            </Field>

            <CustomStyles
              styles={draft.profile.customStyles}
              error={errors.customStyles}
              onChange={(customStyles) => {
                const styleId = [...STYLE_PRESETS, ...customStyles].some((s) => s.id === b.styleId) ? b.styleId : 'expert'
                set('profile', { ...draft.profile, customStyles, behavior: { ...b, styleId } })
              }}
            />

            <div className="grid gap-4 md:grid-cols-2">
              <Field>
                <FieldLabel>Длина комментария</FieldLabel>
                <Choice label="Длина" value={b.length} onChange={(v) => setBehavior('length', v)} options={[{ value: 'short', label: 'Короткий' }, { value: 'medium', label: 'Средний' }, { value: 'long', label: 'Развёрнутый' }]} />
              </Field>
              <Field>
                <FieldLabel>Степень экспертности</FieldLabel>
                <Choice label="Экспертность" value={b.expertise} onChange={(v) => setBehavior('expertise', v)} options={[{ value: 'basic', label: 'Простая' }, { value: 'confident', label: 'Уверенная' }, { value: 'expert', label: 'Экспертная' }]} />
              </Field>
              <Field>
                <FieldLabel>Формальность</FieldLabel>
                <Choice label="Формальность" value={b.formality} onChange={(v) => setBehavior('formality', v)} options={[{ value: 'informal', label: 'Разговорная' }, { value: 'neutral', label: 'Нейтральная' }, { value: 'formal', label: 'Формальная' }]} />
              </Field>
              <Field>
                <FieldLabel>Вопросы в комментариях</FieldLabel>
                <Choice label="Вопросы" value={b.questions} onChange={(v) => setBehavior('questions', v)} options={[{ value: 'never', label: 'Никогда' }, { value: 'sometimes', label: 'Иногда' }, { value: 'often', label: 'Часто' }]} />
              </Field>
              <Field>
                <FieldLabel>Упоминание бренда</FieldLabel>
                <Choice label="Бренд" value={b.brandMentions} onChange={(v) => setBehavior('brandMentions', v)} options={[{ value: 'never', label: 'Запрещено' }, { value: 'when_relevant', label: 'Если уместно' }]} />
              </Field>
              <Field>
                <FieldLabel htmlFor="nc-tone">Тональность</FieldLabel>
                <Input id="nc-tone" value={b.tone} onChange={(e) => setBehavior('tone', e.target.value)} placeholder="Например: спокойная, доброжелательная" maxLength={200} />
              </Field>
            </div>

            <Field orientation="horizontal">
              <Switch id="nc-links" checked={b.links} onCheckedChange={(v) => setBehavior('links', v)} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="nc-links">Разрешить ссылки</FieldLabel>
                <FieldDescription>Не более одной и только по теме. Без этого ссылки, @упоминания и хэштеги отсекаются проверкой качества.</FieldDescription>
              </div>
            </Field>

            <Field data-invalid={!!errors.restrictions || undefined}>
              <FieldLabel htmlFor="nc-restrictions">Запреты и ограничения</FieldLabel>
              <Textarea id="nc-restrictions" rows={2} value={draft.profile.restrictions} onChange={(e) => set('profile', { ...draft.profile, restrictions: e.target.value })} placeholder="Темы, слова и конкуренты, которых нельзя касаться" />
              {errors.restrictions && <FieldError>{errors.restrictions}</FieldError>}
            </Field>
            <Field data-invalid={!!errors.prompt || undefined}>
              <FieldLabel htmlFor="nc-prompt">Дополнительные указания</FieldLabel>
              <Textarea id="nc-prompt" rows={3} value={draft.prompt} onChange={(e) => set('prompt', e.target.value)} placeholder="Свободные инструкции для нейросети поверх настроек выше" />
              {errors.prompt && <FieldError>{errors.prompt}</FieldError>}
            </Field>
          </FieldGroup>
        </Section>

        <Section title="Принципы генерации" description="Применяются всегда и проверяются на этапе контроля качества">
          <ul className="grid gap-x-6 gap-y-1.5 p-4 text-sm sm:grid-cols-2">
            {GENERATION_PRINCIPLES.map((p) => (
              <li key={p} className="flex items-start gap-2">
                <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                {p}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Фильтрация и контроль качества">
          <FieldGroup className="grid gap-4 p-4 sm:grid-cols-2">
            <Field data-invalid={!!errors.minRelevance || undefined}>
              <FieldLabel htmlFor="nc-rel">Минимальная релевантность (0–100)</FieldLabel>
              <Input id="nc-rel" min={0} max={100} step={1} {...num('minRelevance')} />
              {errors.minRelevance ? <FieldError>{errors.minRelevance}</FieldError> : <FieldDescription>Посты с оценкой ниже не попадают в генерацию.</FieldDescription>}
            </Field>
            <Field data-invalid={!!errors.minQuality || undefined}>
              <FieldLabel htmlFor="nc-q">Минимальное качество (0–100)</FieldLabel>
              <Input id="nc-q" min={0} max={100} step={1} {...num('minQuality')} />
              {errors.minQuality ? <FieldError>{errors.minQuality}</FieldError> : <FieldDescription>Ниже — повторная генерация или ручная модерация.</FieldDescription>}
            </Field>
            <Field data-invalid={!!errors.variantsCount || undefined}>
              <FieldLabel htmlFor="nc-v">Вариантов на пост</FieldLabel>
              <Input id="nc-v" min={1} max={5} step={1} {...num('variantsCount')} />
              {errors.variantsCount && <FieldError>{errors.variantsCount}</FieldError>}
            </Field>
            <Field data-invalid={!!errors.maxRegenerations || undefined}>
              <FieldLabel htmlFor="nc-r">Автоматических перегенераций</FieldLabel>
              <Input id="nc-r" min={0} max={5} step={1} {...num('maxRegenerations')} />
              {errors.maxRegenerations ? <FieldError>{errors.maxRegenerations}</FieldError> : <FieldDescription>Сколько раз переписать, если ни один вариант не прошёл проверку.</FieldDescription>}
            </Field>
            <Field data-invalid={!!errors.minPostLength || undefined}>
              <FieldLabel htmlFor="nc-len">Минимальная длина поста (символов)</FieldLabel>
              <Input id="nc-len" min={0} step={1} {...num('minPostLength')} />
              {errors.minPostLength ? <FieldError>{errors.minPostLength}</FieldError> : <FieldDescription>Посты короче, например фото без подписи, пропускаются.</FieldDescription>}
            </Field>
            <Field orientation="horizontal" className="self-center">
              <Switch id="nc-disc" checked={draft.analyzeDiscussion} onCheckedChange={(v) => set('analyzeDiscussion', v)} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="nc-disc">Учитывать обсуждение</FieldLabel>
                <FieldDescription>Перед генерацией читаются последние комментарии под постом.</FieldDescription>
              </div>
            </Field>
          </FieldGroup>
        </Section>

        <Section title="Языковая модель">
          <FieldGroup className="p-4">
            <Field data-invalid={!!errors.model || undefined}>
              <FieldLabel htmlFor="nc-model">Модель</FieldLabel>
              <ModelPicker id="nc-model" value={draft.model} onChange={(v) => set('model', v)} invalid={!!errors.model} />
              <FieldDescription>
                {draft.model ? (
                  <>
                    Используется для анализа, генерации и проверки.{' '}
                    <button type="button" className="underline underline-offset-2" onClick={() => set('model', '')}>
                      Сбросить на модель по умолчанию
                    </button>
                  </>
                ) : (
                  'Не выбрана — используется модель по умолчанию. Провайдер и API-ключ задаются в разделе «Настройки».'
                )}
              </FieldDescription>
            </Field>
          </FieldGroup>
        </Section>

        <div className="sticky bottom-0 z-10 -mx-4 flex items-center gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
          <Button type="submit" size="sm" disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить настройки
          </Button>
          {dirty && (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(initial); setErrors({}) }} disabled={saving}>
                Отменить
              </Button>
              <span className="text-xs text-muted-foreground">Есть несохранённые изменения</span>
            </>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-4">
        <NeurocommentPreview draft={draft} />
      </div>
    </form>
  )
}

function CustomStyles({ styles, onChange, error }: { styles: NeurocommentStyle[]; onChange: (s: NeurocommentStyle[]) => void; error?: string }) {
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')

  return (
    <Field data-invalid={!!error || undefined}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel>Собственные стили</FieldLabel>
        {!adding && (
          <Button type="button" size="xs" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon data-icon="inline-start" />
            Создать стиль
          </Button>
        )}
      </div>
      {styles.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {styles.map((s) => (
            <li key={s.id} className="flex items-start gap-3 px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium">{s.name}</span>
                <span className="text-xs text-muted-foreground text-pretty">{s.instructions}</span>
              </div>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={`Удалить стиль «${s.name}»`} onClick={() => onChange(styles.filter((x) => x.id !== s.id))}>
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название стиля" aria-label="Название стиля" maxLength={60} className="bg-background" />
          <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={3} placeholder="Как писать в этом стиле: манера, подача, чего избегать" aria-label="Описание стиля" className="bg-background" />
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!name.trim() || instructions.trim().length < 10}
              onClick={() => {
                onChange([...styles, { id: `custom-${crypto.randomUUID().slice(0, 8)}`, name: name.trim(), instructions: instructions.trim() }])
                setName('')
                setInstructions('')
                setAdding(false)
              }}
            >
              Добавить
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
              Отмена
            </Button>
          </div>
        </div>
      )}
      {error ? <FieldError>{error}</FieldError> : styles.length === 0 && !adding && <FieldDescription>Опишите свою манеру, если готовых стилей недостаточно. Сохраняется вместе с настройками.</FieldDescription>}
    </Field>
  )
}
