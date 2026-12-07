'use client'

import { useState } from 'react'
import { BotIcon, HandIcon, MessagesSquareIcon, OctagonXIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { EmptyState } from '@/components/shared/data-states'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useCategoryDialogs } from '@/lib/api/hooks'
import type { DialogItem } from '@/lib/api/engagement'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import type { CategoryDialog, ConversationIntent, ConversationMode } from '@/lib/types'
import { cn } from '@/lib/utils'

const MODE_META: Record<ConversationMode, { label: string; className: string }> = {
  auto: { label: 'Ведёт AI', className: 'bg-primary/10 text-primary' },
  handoff: { label: 'У коллеги', className: 'bg-chart-2/15 text-chart-2' },
  stopped: { label: 'Остановлена', className: 'bg-muted text-muted-foreground' },
  done: { label: 'Завершена', className: 'bg-muted text-muted-foreground' },
}

const INTENT_LABEL: Record<ConversationIntent, string> = { none: '', interested: 'интересуется', buying: 'готов купить', refused: 'отказ' }

function DialogSettings({ category }: { category: CategoryView }) {
  const [draft, setDraft] = useState<CategoryDialog>(category.dialog)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const dirty = JSON.stringify(draft) !== JSON.stringify(category.dialog)
  const set = <K extends keyof CategoryDialog>(k: K, v: CategoryDialog[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors((e) => ({ ...e, [k === 'prompt' ? 'dialogPrompt' : k === 'model' ? 'dialogModel' : k]: '' }))
  }
  const firstReplyOff = !category.delivery.replyEnabled

  async function save() {
    setSaving(true)
    try {
      await api.updateCategory(category.id, { dialog: draft })
      await revalidate('category', 'category-changes')
      toast.success('Настройки переписки сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <Field orientation="horizontal">
        <Switch id="dlg-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
        <div className="flex flex-col gap-0.5">
          <FieldLabel htmlFor="dlg-enabled">AI продолжает переписку в ЛС</FieldLabel>
          <FieldDescription>
            После первого ответа автору аккаунт отвечает на его сообщения, определяет намерение купить и передаёт тёплого клиента коллеге.
            {firstReplyOff && ' Сейчас первый ответ автору выключен — переписке не с чего начаться.'}
          </FieldDescription>
        </div>
      </Field>
      {draft.enabled && (
        <FieldGroup>
          <Field data-invalid={!!errors.dialogPrompt || undefined}>
            <FieldLabel htmlFor="dlg-prompt">Как вести диалог</FieldLabel>
            <Textarea
              id="dlg-prompt"
              rows={5}
              value={draft.prompt}
              onChange={(e) => set('prompt', e.target.value)}
              placeholder="Мы — бригада отделочников. Уточни объём и сроки, предложи бесплатный выезд замерщика. Если клиент спрашивает цену — назови вилку от 3 000 ₽/м² и предложи замер."
              aria-invalid={!!errors.dialogPrompt || undefined}
            />
            {errors.dialogPrompt ? <FieldError>{errors.dialogPrompt}</FieldError> : <FieldDescription>Что выяснить, к чему подвести и какие факты можно называть.</FieldDescription>}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="dlg-turns">Сообщений AI, максимум</FieldLabel>
              <Input id="dlg-turns" type="number" min={1} max={30} value={draft.maxTurns} onChange={(e) => set('maxTurns', Number(e.target.value))} />
              <FieldDescription>Дальше — передача коллеге или завершение.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="dlg-delay">Пауза перед ответом, с</FieldLabel>
              <Input id="dlg-delay" type="number" min={0} max={3600} value={draft.replyDelaySeconds} onChange={(e) => set('replyDelaySeconds', Number(e.target.value))} />
              <FieldDescription>Сообщения клиента за паузу получают один ответ.</FieldDescription>
            </Field>
          </div>
          <Field data-invalid={!!errors.dialogModel || undefined}>
            <FieldLabel htmlFor="dlg-model">Модель</FieldLabel>
            <ModelPicker id="dlg-model" value={draft.model} onChange={(v) => set('model', v)} invalid={!!errors.dialogModel} />
            {errors.dialogModel ? <FieldError>{errors.dialogModel}</FieldError> : <FieldDescription>Пусто — модель ответа категории.</FieldDescription>}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={!!errors.handoffContact || undefined}>
              <FieldLabel htmlFor="dlg-contact">Коллега для передачи</FieldLabel>
              <Input id="dlg-contact" value={draft.handoffContact} onChange={(e) => set('handoffContact', e.target.value)} placeholder="@manager" aria-invalid={!!errors.handoffContact || undefined} />
              {errors.handoffContact ? <FieldError>{errors.handoffContact}</FieldError> : <FieldDescription>Пусто — AI не передаёт, а ведёт до конца.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="dlg-handoff">Сообщение при передаче</FieldLabel>
              <Input id="dlg-handoff" value={draft.handoffMessage} onChange={(e) => set('handoffMessage', e.target.value)} disabled={!draft.handoffContact} />
              <FieldDescription>{'{contact}'} — контакт коллеги. Пусто — передать молча.</FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="dlg-stop">Стоп-сообщение</FieldLabel>
            <Input id="dlg-stop" value={draft.stopMessage} onChange={(e) => set('stopMessage', e.target.value)} />
            <FieldDescription>Ответ, если клиент пишет «стоп», «не пишите» и т. п. Пусто — просто замолчать.</FieldDescription>
          </Field>
        </FieldGroup>
      )}
      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={!dirty || saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
        {dirty && (
          <Button variant="ghost" onClick={() => setDraft(category.dialog)}>
            Отменить
          </Button>
        )}
      </div>
    </div>
  )
}

function DialogRow({ item, onMode }: { item: DialogItem; onMode: (id: string, mode: Exclude<ConversationMode, 'done'>) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const run = async (mode: Exclude<ConversationMode, 'done'>) => {
    setBusy(true)
    await onMode(item.id, mode)
    setBusy(false)
  }
  const meta = MODE_META[item.mode]
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{item.authorUsername ? `@${item.authorUsername}` : item.authorName}</span>
          <Badge variant="outline" className={cn('border-transparent', meta.className)}>
            {meta.label}
          </Badge>
          {INTENT_LABEL[item.intent] && <span className="text-xs text-muted-foreground">{INTENT_LABEL[item.intent]}</span>}
          <span className="text-xs text-muted-foreground">
            · {item.accountName} · AI: {item.aiTurns}
          </span>
        </div>
        {item.lastText && (
          <p className="truncate text-xs text-muted-foreground">
            {item.lastDirection === 'in' ? 'Клиент: ' : 'Мы: '}
            {item.lastText}
          </p>
        )}
        {item.modeReason && item.mode !== 'auto' && <p className="text-xs text-muted-foreground">{item.modeReason}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {item.lastAt && <RelativeTime iso={item.lastAt} className="mr-2 text-xs text-muted-foreground" />}
        {busy ? (
          <Spinner />
        ) : item.mode === 'auto' ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => run('handoff')}>
              <HandIcon data-icon="inline-start" />
              Забрать
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Остановить переписку" onClick={() => run('stopped')}>
              <OctagonXIcon />
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => run('auto')}>
            <BotIcon data-icon="inline-start" />
            Вернуть AI
          </Button>
        )}
      </div>
    </li>
  )
}

function DialogList({ categoryId }: { categoryId: string }) {
  const { data, mutate } = useCategoryDialogs(categoryId)
  async function setMode(id: string, mode: Exclude<ConversationMode, 'done'>) {
    try {
      await api.setConversationMode(id, mode)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  if (!data) return <div className="p-4 text-sm text-muted-foreground">Загрузка переписок…</div>
  if (!data.items.length) {
    return (
      <div className="p-4">
        <EmptyState icon={MessagesSquareIcon} title="Переписок пока нет" description="Они появятся после первого ответа автору в ЛС." />
      </div>
    )
  }
  return (
    <>
      <div className="flex flex-wrap gap-x-6 gap-y-1 border-b px-4 py-2 text-xs text-muted-foreground tabular">
        <span>
          Тёплых: <span className="font-medium text-foreground">{data.warm}</span>
        </span>
        {(Object.keys(MODE_META) as ConversationMode[]).map((m) => (
          <span key={m}>
            {MODE_META[m].label}: {data.counts[m]}
          </span>
        ))}
      </div>
      <ol className="flex max-h-[32rem] flex-col divide-y overflow-y-auto">
        {data.items.map((item) => (
          <DialogRow key={item.id} item={item} onMode={setMode} />
        ))}
      </ol>
    </>
  )
}

export function CategoryDialogSection({ category }: { category: CategoryView }) {
  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Section title="Многошаговая переписка" description="Ответы на сообщения клиента в ЛС после первого ответа.">
        <DialogSettings key={category.updatedAt} category={category} />
      </Section>
      <Section title="Переписки" description="Сверху — тёплые клиенты. Ответ вручную из аккаунта автоматически забирает переписку у AI.">
        <DialogList categoryId={category.id} />
      </Section>
    </div>
  )
}
