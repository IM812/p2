'use client'

import { useMemo, useState } from 'react'
import { MessageCircleIcon, UserPlusIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { EmptyState } from '@/components/shared/data-states'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useChatActivity } from '@/lib/api/hooks'
import type { ChatActivityChat, ChatActivityPost } from '@/lib/api/engagement'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import { formatNumber } from '@/lib/format'
import type { CategoryChatActivity } from '@/lib/types'
import { cn } from '@/lib/utils'

const STATUS_META: Record<ChatActivityPost['status'], { label: string; className: string }> = {
  sent: { label: 'Отправлено', className: 'bg-primary/10 text-primary' },
  skipped: { label: 'Пропуск', className: 'bg-muted text-muted-foreground' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
}

const NUMBER_FIELDS: { key: keyof CategoryChatActivity; label: string; hint: string; min: number; max: number }[] = [
  { key: 'perAccountPerDay', label: 'Реплик на чаттера в сутки', hint: 'Во всех чатах вместе.', min: 1, max: 100 },
  { key: 'perChatPerDay', label: 'Реплик в одном чате в сутки', hint: 'От всех наших аккаунтов.', min: 1, max: 50 },
  { key: 'accountGapMinutes', label: 'Пауза чаттера, мин', hint: 'Между его репликами.', min: 5, max: 1440 },
  { key: 'chatGapMinutes', label: 'Пауза в чате, мин', hint: 'Между нашими репликами в чате.', min: 10, max: 2880 },
  { key: 'freshMinutes', label: 'Свежесть сообщения, мин', hint: 'На более старые не отвечаем.', min: 10, max: 1440 },
]

function ChatPicker({ chats, selected, onChange }: { chats: ChatActivityChat[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const [query, setQuery] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const set = useMemo(() => new Set(selected), [selected])
  const shown = chats.filter((c) => (!onlySelected || set.has(c.telegramId)) && (!query || `${c.title} ${c.username ?? ''}`.toLowerCase().includes(query.toLowerCase())))
  const toggle = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter((x) => x !== id))

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск чата" className="max-w-xs" aria-label="Поиск чата" />
        <Button variant="outline" size="sm" onClick={() => setOnlySelected((v) => !v)} aria-pressed={onlySelected}>
          {onlySelected ? 'Показать все' : `Только выбранные (${selected.length})`}
        </Button>
        {selected.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange([])}>
            Снять все
          </Button>
        )}
      </div>
      <ul className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-md border">
        {shown.slice(0, 300).map((c) => {
          const id = `act-chat-${c.telegramId}`
          return (
            <li key={c.telegramId} className="flex items-center gap-3 px-3 py-2">
              <Checkbox id={id} checked={set.has(c.telegramId)} onCheckedChange={(v) => toggle(c.telegramId, !!v)} />
              <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col">
                <span className="truncate text-sm">{c.title || c.telegramId}</span>
                <span className="text-xs text-muted-foreground">
                  {c.username ? `@${c.username} · ` : 'без ссылки · '}
                  {c.spammers ? `чаттеров в чате: ${c.spammers}` : 'чаттеров нет'}
                  {c.sent24h ? ` · реплик за сутки: ${c.sent24h}` : ''}
                </span>
              </label>
            </li>
          )
        })}
        {!shown.length && <li className="px-3 py-4 text-sm text-muted-foreground">Ничего не найдено</li>}
      </ul>
    </div>
  )
}

function ActivitySettings({ category, chats }: { category: CategoryView; chats: ChatActivityChat[] }) {
  const [draft, setDraft] = useState<CategoryChatActivity>(category.chatActivity)
  const [saving, setSaving] = useState(false)
  const [joining, setJoining] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const dirty = JSON.stringify(draft) !== JSON.stringify(category.chatActivity)
  const set = <K extends keyof CategoryChatActivity>(k: K, v: CategoryChatActivity[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors({})
  }
  const noSpammers = !category.delivery.spammerAccountIds.length

  async function save() {
    setSaving(true)
    try {
      await api.updateCategory(category.id, { chatActivity: draft })
      await revalidate('category', 'category-changes')
      toast.success('Настройки общения в чатах сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function join() {
    setJoining(true)
    try {
      const r = await api.joinSpammersToChats(category.id, 'activity')
      await revalidate('category', 'catalog')
      toast.success(r.queued || r.retried || r.enabled ? `В очередь вступлений: ${formatNumber(r.queued)}, повтор: ${r.retried}, включено: ${r.enabled}` : 'Чаттеры уже во всех выбранных чатах', {
        description: [r.unassigned ? `Без места: ${r.unassigned}` : '', r.noLink ? `Без ссылки (добавить вручную): ${r.noLink}` : ''].filter(Boolean).join('. ') || undefined,
      })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setJoining(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <Field orientation="horizontal">
        <Switch id="act-enabled" checked={draft.enabled} onCheckedChange={(v) => set('enabled', !!v)} />
        <div className="flex flex-col gap-0.5">
          <FieldLabel htmlFor="act-enabled">Чаттеры общаются в чатах</FieldLabel>
          <FieldDescription>
            Чаттер читает свежие сообщения своего чата, нейросеть выбирает обсуждение и пишет короткую живую реплику ответом. Аккаунты выглядят живыми участниками, а не
            только отвечают на заявки.
            {noSpammers && ' У категории не выбраны чаттеры — сначала выберите их во вкладке «Ответы: ЛС и чат».'}
            {category.delivery.replyTestMode && ' Включён тестовый режим ответов — реплики уходят в тестовую группу, а не в чаты.'}
          </FieldDescription>
        </div>
      </Field>
      <FieldGroup>
        <Field data-invalid={!!errors.activityPrompt || undefined}>
          <FieldLabel htmlFor="act-prompt">Роль и манера общения</FieldLabel>
          <Textarea
            id="act-prompt"
            rows={9}
            value={draft.prompt}
            onChange={(e) => set('prompt', e.target.value)}
            placeholder="Ты — обычный житель, который помогает ребятам на фронте. Поддерживай тех, кто ждёт родных, благодари волонтёров…"
            aria-invalid={!!errors.activityPrompt || undefined}
          />
          {errors.activityPrompt ? (
            <FieldError>{errors.activityPrompt}</FieldError>
          ) : (
            <FieldDescription>Кто ты, как реагировать на типичные сообщения. Общие правила (коротко, без ссылок, рекламы и выдуманных фактов) добавляются сами.</FieldDescription>
          )}
        </Field>
        <Field data-invalid={!!errors.activityModel || undefined}>
          <FieldLabel htmlFor="act-model">Модель</FieldLabel>
          <ModelPicker id="act-model" value={draft.model} onChange={(v) => set('model', v)} invalid={!!errors.activityModel} />
          {errors.activityModel ? <FieldError>{errors.activityModel}</FieldError> : <FieldDescription>Пусто — модель ответа чаттера.</FieldDescription>}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {NUMBER_FIELDS.map((f) => (
            <Field key={f.key}>
              <FieldLabel htmlFor={`act-${f.key}`}>{f.label}</FieldLabel>
              <Input id={`act-${f.key}`} type="number" min={f.min} max={f.max} value={draft[f.key] as number} onChange={(e) => set(f.key, Number(e.target.value) as never)} />
              <FieldDescription>{f.hint}</FieldDescription>
            </Field>
          ))}
        </div>
        <Field data-invalid={!!errors.activityReportChat || undefined}>
          <FieldLabel htmlFor="act-report-chat">Группа для отчётов</FieldLabel>
          <Input
            id="act-report-chat"
            inputMode="numeric"
            value={draft.reportChatId}
            onChange={(e) => set('reportChatId', e.target.value)}
            placeholder="-5359817517"
            aria-invalid={!!errors.activityReportChat || undefined}
          />
          {errors.activityReportChat ? (
            <FieldError>{errors.activityReportChat}</FieldError>
          ) : (
            <FieldDescription>Бот категории пришлёт сюда каждую реплику чаттера: кто, где, на что и что ответил. Бот должен быть в группе. Пусто — отчётов нет.</FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel>Чаты для общения · выбрано {draft.chatIds.length || 'все'}</FieldLabel>
          <FieldDescription>Только супергруппы категории. Пусто — все чаты категории, где состоит чаттер.</FieldDescription>
          <ChatPicker chats={chats} selected={draft.chatIds} onChange={(ids) => set('chatIds', ids)} />
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save} disabled={!dirty || saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
        {dirty && (
          <Button variant="ghost" onClick={() => setDraft(category.chatActivity)}>
            Отменить
          </Button>
        )}
        <Button variant="outline" onClick={join} disabled={joining || dirty || noSpammers}>
          {joining ? <Spinner data-icon="inline-start" /> : <UserPlusIcon data-icon="inline-start" />}
          Вступить чаттерами в выбранные чаты
        </Button>
      </div>
    </div>
  )
}

function PostRow({ item }: { item: ChatActivityPost }) {
  const meta = STATUS_META[item.status]
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{item.accountName}</span>
        <Badge variant="outline" className={cn('border-transparent', meta.className)}>
          {item.testMode ? 'Тест' : meta.label}
        </Badge>
        <span className="min-w-0 truncate text-xs text-muted-foreground">в «{item.chatTitle}»</span>
        <RelativeTime iso={item.createdAt} className="ml-auto text-xs text-muted-foreground" />
      </div>
      {item.replyToText && (
        <p className="line-clamp-2 border-l-2 pl-2 text-xs text-muted-foreground">
          {item.replyToAuthor ? `${item.replyToAuthor}: ` : ''}
          {item.replyToText}
        </p>
      )}
      {item.text && item.status === 'sent' && <p className="text-pretty text-sm leading-relaxed">{item.text}</p>}
      {item.note && item.status !== 'sent' && <p className="text-xs text-muted-foreground">{item.note}</p>}
    </li>
  )
}

export function CategoryChatActivitySection({ category }: { category: CategoryView }) {
  const { data } = useChatActivity(category.id)
  const [showSkipped, setShowSkipped] = useState(false)
  const items = (data?.items ?? []).filter((i) => showSkipped || i.status !== 'skipped')

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Section title="Общение в чатах" description="Чаттеры сами участвуют в обсуждениях чатов категории, а не только отвечают на заявки.">
        {data ? <ActivitySettings key={category.updatedAt} category={category} chats={data.chats} /> : <div className="p-4 text-sm text-muted-foreground">Загрузка…</div>}
      </Section>
      <Section title="Реплики чаттеров" description="Что и где написали чаттеры. Обновляется каждые 30 секунд.">
        {data && (
          <div className="flex flex-col gap-2 border-b px-4 py-3 text-xs text-muted-foreground tabular">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                За сутки отправлено: <span className="font-medium text-foreground">{data.sent24h}</span>
              </span>
              <span>Пропусков: {data.skipped24h}</span>
              <span>Ошибок: {data.failed24h}</span>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {data.perSpammer.map((s) => (
                <span key={s.accountId}>
                  {s.name}: {s.sent24h} реплик · в {s.chats} чатах
                </span>
              ))}
            </div>
            <label className="flex items-center gap-2">
              <Checkbox checked={showSkipped} onCheckedChange={(v) => setShowSkipped(!!v)} />
              Показывать пропуски
            </label>
          </div>
        )}
        {!data ? (
          <div className="p-4 text-sm text-muted-foreground">Загрузка…</div>
        ) : items.length ? (
          <ol className="flex max-h-[40rem] flex-col divide-y overflow-y-auto">
            {items.map((i) => (
              <PostRow key={i.id} item={i} />
            ))}
          </ol>
        ) : (
          <div className="p-4">
            <EmptyState icon={MessageCircleIcon} title="Реплик пока нет" description="Они появятся, когда чаттеры найдут свежие обсуждения в выбранных чатах." />
          </div>
        )}
      </Section>
    </div>
  )
}
