'use client'

import { useState } from 'react'
import { ArrowRightLeftIcon, CpuIcon, GaugeIcon, PlusIcon, ShieldCheckIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import type { CategoryReplyRules } from '@/lib/types'

type Draft = Omit<CategoryReplyRules, 'stopWords' | 'dailyReplyLimit'> & { stopWords: string; dailyReplyLimit: string }

const toDraft = (r: CategoryReplyRules): Draft => ({ ...r, stopWords: r.stopWords.join('\n'), dailyReplyLimit: String(r.dailyReplyLimit) })

const fromDraft = (d: Draft): CategoryReplyRules => ({
  ...d,
  fallbackModels: d.fallbackModels.map((m) => m.trim()).filter(Boolean),
  stopWords: d.stopWords
    .split('\n')
    .map((w) => w.trim())
    .filter(Boolean),
  dailyReplyLimit: Number(d.dailyReplyLimit) || 0,
})

const CHECK_PLACEHOLDER = `Ответь pass = true, если сообщение:
— обращается к автору на «вы» и по делу его запроса;
— не содержит цен, ссылок и обещаний;
— не похоже на рекламу.
Иначе pass = false и коротко объясни причину.`

const SectionTitle = ({ icon: Icon, children }: { icon: typeof CpuIcon; children: React.ReactNode }) => (
  <span className="flex items-center gap-2">
    <Icon aria-hidden className="size-4 text-muted-foreground" />
    {children}
  </span>
)

export function CategoryReplyRulesTab({ category }: { category: CategoryView }) {
  const saved = toDraft(category.replyRules)
  const [draft, setDraft] = useState<Draft>(saved)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const d = category.delivery
  const spammersOn = d.replyEnabled && d.replyRoute !== 'private'
  const sendersOn = d.replyEnabled && d.replyRoute !== 'chat'

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((x) => ({ ...x, [k]: v }))
    setErrors((e) => ({ ...e, [k]: '' }))
  }
  const setRedirect = (patch: Partial<Draft['redirect']>) => {
    setDraft((x) => ({ ...x, redirect: { ...x.redirect, ...patch } }))
    setErrors((e) => ({ ...e, redirectTemplate: '', redirectPrompt: '' }))
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const next: Record<string, string> = {}
    if (!/^\d{1,6}$/.test(draft.dailyReplyLimit.trim())) next.dailyReplyLimit = 'Целое число от 0'
    if (draft.redirect.enabled && draft.redirect.mode === 'template' && !draft.redirect.template.trim()) next.redirectTemplate = 'Введите текст служебного сообщения'
    if (draft.redirect.enabled && draft.redirect.mode === 'ai' && !draft.redirect.prompt.trim()) next.redirectPrompt = 'Опишите, что должен написать чаттер'
    setErrors(next)
    if (Object.keys(next).length) return
    setSaving(true)
    try {
      await api.updateCategory(category.id, { replyRules: fromDraft(draft) })
      await revalidate('category', 'category-changes')
      toast.success('Контроль ответов сохранён', { description: 'Новые правила применяются к следующим ответам.' })
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <div
        className={cn(
          'sticky top-12 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 backdrop-blur transition-colors',
          dirty ? 'border-primary/40 bg-primary/5' : 'bg-background/95',
        )}
      >
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {dirty ? <span className="font-medium text-foreground">Есть несохранённые изменения</span> : 'Все изменения сохранены'}
        </p>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button type="button" variant="ghost" size="sm" onClick={() => (setDraft(saved), setErrors({}))} disabled={saving}>
              Отменить
            </Button>
          )}
          <Button type="submit" size="sm" disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </div>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title={<SectionTitle icon={ShieldCheckIcon}>Проверка перед отправкой</SectionTitle>} description="Вторая нейросеть читает готовый текст и решает, можно ли его отправить">
          <FieldGroup className="p-4">
            <Field>
              <FieldLabel htmlFor="rr-sender-check">Проверка ответа сендера (ЛС)</FieldLabel>
              <Textarea id="rr-sender-check" rows={5} value={draft.senderCheckPrompt} onChange={(e) => set('senderCheckPrompt', e.target.value)} placeholder={CHECK_PLACEHOLDER} />
              <FieldDescription>Пусто — без проверки.{!sendersOn && ' Сейчас сендеры не отвечают — правило начнёт работать, когда включите ответы в ЛС.'}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="rr-spammer-check">Проверка ответа чаттера (чат)</FieldLabel>
              <Textarea id="rr-spammer-check" rows={5} value={draft.spammerCheckPrompt} onChange={(e) => set('spammerCheckPrompt', e.target.value)} placeholder={CHECK_PLACEHOLDER} />
              <FieldDescription>Пусто — без проверки.{!spammersOn && ' Сейчас чаттеры не отвечают — правило начнёт работать, когда включите ответы в чат.'}</FieldDescription>
            </Field>
            <FieldSet>
              <FieldLegend variant="label">Если проверка не пройдена</FieldLegend>
              <ToggleGroup
                variant="outline"
                value={[draft.onCheckFail]}
                onValueChange={(v) => v[0] && set('onCheckFail', v[0] as Draft['onCheckFail'])}
                className="w-full"
              >
                <ToggleGroupItem value="regenerate" className="flex-1">
                  Переписать один раз
                </ToggleGroupItem>
                <ToggleGroupItem value="skip" className="flex-1">
                  Не отправлять
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {draft.onCheckFail === 'regenerate'
                  ? 'Нейросеть напишет новый вариант с учётом замечания. Не прошёл и он — ответ не отправляется, причина в журнале.'
                  : 'Ответ сразу не отправляется, причина видна в журнале событий.'}{' '}
                Проверяются только тексты от нейросети — шаблоны отправляются как есть.
              </FieldDescription>
            </FieldSet>
            <Field data-invalid={!!errors.checkModel || undefined}>
              <FieldLabel htmlFor="rr-check-model">Модель проверки</FieldLabel>
              <ModelPicker id="rr-check-model" value={draft.checkModel} onChange={(v) => set('checkModel', v)} invalid={!!errors.checkModel} />
              {errors.checkModel ? <FieldError>{errors.checkModel}</FieldError> : <FieldDescription>Пусто — модель по умолчанию. Для проверки хватит быстрой и дешёвой.</FieldDescription>}
            </Field>
          </FieldGroup>
        </Section>

        <div className="flex flex-col gap-4">
          <Section title={<SectionTitle icon={ArrowRightLeftIcon}>Передача лида от чаттера сендеру</SectionTitle>} description="Автор ответил чаттеру в чате — разговор переходит в ЛС">
            <FieldGroup className="p-4">
              <Field orientation="horizontal">
                <Switch id="rr-redirect" checked={draft.redirect.enabled} onCheckedChange={(v) => setRedirect({ enabled: !!v })} />
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor="rr-redirect">Передавать сендеру</FieldLabel>
                  <FieldDescription>
                    Раз в минуту проверяем ответы на сообщения чаттера. Автор ответил — чаттер пишет служебное сообщение в чат, а сендер открывает ЛС и
                    продолжает переписку. Отказ («не пишите», стоп-слова) лид не передаёт.
                  </FieldDescription>
                </div>
              </Field>
              {draft.redirect.enabled && (
                <>
                  {(!d.senderAccountIds.length || !d.spammerAccountIds.length) && (
                    <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-pretty">
                      {!d.spammerAccountIds.length ? 'В категории нет чаттеров — отвечать в чат и передавать лида будет некому.' : 'В категории нет сендеров — лид не передастся.'} Выберите аккаунты на вкладке
                      «Аккаунты, бот и доставка».
                    </p>
                  )}
                  <FieldSet>
                    <FieldLegend variant="label">Служебное сообщение в чат</FieldLegend>
                    <ToggleGroup variant="outline" value={[draft.redirect.mode]} onValueChange={(v) => v[0] && setRedirect({ mode: v[0] as 'template' | 'ai' })} className="w-full">
                      <ToggleGroupItem value="template" className="flex-1">
                        Шаблон
                      </ToggleGroupItem>
                      <ToggleGroupItem value="ai" className="flex-1">
                        Нейросеть
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </FieldSet>
                  {draft.redirect.mode === 'template' ? (
                    <Field data-invalid={!!errors.redirectTemplate || undefined}>
                      <FieldLabel htmlFor="rr-redirect-template">Текст</FieldLabel>
                      <Textarea id="rr-redirect-template" rows={3} value={draft.redirect.template} onChange={(e) => setRedirect({ template: e.target.value })} aria-invalid={!!errors.redirectTemplate || undefined} />
                      {errors.redirectTemplate ? (
                        <FieldError>{errors.redirectTemplate}</FieldError>
                      ) : (
                        <FieldDescription>{'{first_name}'}, {'{name}'}, {'{category}'}, {'{chat}'} подставятся. Пусто нельзя — без сообщения переход в ЛС выглядит резко.</FieldDescription>
                      )}
                    </Field>
                  ) : (
                    <Field data-invalid={!!errors.redirectPrompt || undefined}>
                      <FieldLabel htmlFor="rr-redirect-prompt">Промпт</FieldLabel>
                      <Textarea id="rr-redirect-prompt" rows={4} value={draft.redirect.prompt} onChange={(e) => setRedirect({ prompt: e.target.value })} aria-invalid={!!errors.redirectPrompt || undefined} />
                      {errors.redirectPrompt ? <FieldError>{errors.redirectPrompt}</FieldError> : <FieldDescription>Модель — как у ответа чаттера.</FieldDescription>}
                    </Field>
                  )}
                  <p className="text-xs text-pretty text-muted-foreground">
                    Первое сообщение в ЛС пишется по настройкам сендера и учитывает, что автор ответил в чате. Дальше переписку ведёт AI с вкладки «Переписка», если она
                    включена.
                  </p>
                </>
              )}
            </FieldGroup>
          </Section>

          <Section title={<SectionTitle icon={GaugeIcon}>Лимит и стоп-слова</SectionTitle>}>
            <FieldGroup className="p-4">
              <Field data-invalid={!!errors.dailyReplyLimit || undefined}>
                <FieldLabel htmlFor="rr-limit">Максимум ответов за 24 часа</FieldLabel>
                <Input
                  id="rr-limit"
                  inputMode="numeric"
                  className="max-w-40"
                  value={draft.dailyReplyLimit}
                  onChange={(e) => set('dailyReplyLimit', e.target.value)}
                  aria-invalid={!!errors.dailyReplyLimit || undefined}
                />
                {errors.dailyReplyLimit ? (
                  <FieldError>{errors.dailyReplyLimit}</FieldError>
                ) : (
                  <FieldDescription>Первые ответы сендеров и чаттеров вместе с передачами лидов. Сверх лимита ответы ждут, а не теряются. 0 — без лимита.</FieldDescription>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="rr-stop">Стоп-слова клиента</FieldLabel>
                <Textarea id="rr-stop" rows={4} value={draft.stopWords} onChange={(e) => set('stopWords', e.target.value)} placeholder={'неинтересно\nуже нашли\nне актуально'} />
                <FieldDescription>
                  По одному слову или фразе в строке. Клиент написал такое — AI прекращает переписку и отправляет стоп-сообщение. «Стоп», «не пишите» и подобные
                  распознаются всегда.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </Section>

          <Section title={<SectionTitle icon={CpuIcon}>Резервные модели</SectionTitle>} description="Если основная модель недоступна, ответ пишет следующая по списку">
            <FieldGroup className="p-4">
              <FallbackModels value={draft.fallbackModels} onChange={(v) => set('fallbackModels', v)} error={errors.fallbackModels} />
            </FieldGroup>
          </Section>
        </div>
      </div>
    </form>
  )
}

function FallbackModels({ value, onChange, error }: { value: string[]; onChange: (v: string[]) => void; error?: string }) {
  const update = (i: number, v: string) => onChange(value.map((m, j) => (j === i ? v : m)))
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel>Порядок замены</FieldLabel>
      {value.length > 0 && (
        <ol className="flex flex-col gap-2">
          {value.map((m, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <ModelPicker id={`rr-fallback-${i}`} value={m} onChange={(v) => update(i, v)} invalid={!!error} />
              </div>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Убрать модель ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <XIcon />
              </Button>
            </li>
          ))}
        </ol>
      )}
      {value.length < 5 && (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => onChange([...value, ''])}>
          <PlusIcon data-icon="inline-start" />
          Добавить модель
        </Button>
      )}
      {error ? (
        <FieldError>{error}</FieldError>
      ) : (
        <FieldDescription>Работает для ответов, проверки, передачи лида и переписки. До 5 моделей; пустые строки не сохраняются.</FieldDescription>
      )}
    </Field>
  )
}
