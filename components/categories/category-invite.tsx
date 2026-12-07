'use client'

import { useState } from 'react'
import { EyeIcon, ListIcon, RotateCcwIcon, SendIcon, UserPlusIcon, UsersIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { INVITE_STATUS, Pill } from '@/components/growth/labels'
import { api, errorMessage, revalidate, useAccounts, useCategoryGrowth, useInviteTasks, useJoinActivity } from '@/lib/api/hooks'
import type { InviteStatus } from '@/lib/api/growth'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import { MAX_ADD_PER_ACCOUNT_DAILY, type InviteSettings } from '@/lib/growth-settings'
import { formatNumber } from '@/lib/format'
import { CategoryAccountsPicker } from './category-accounts-picker'
import { InviteLiveStatus } from './invite-status'
import { NumberField, SaveBar, SectionTitle } from './growth-save-bar'
import { humanizeError } from "@/lib/error-explain"

export function CategoryInviteTab({ category }: { category: CategoryView }) {
  const { data, error, mutate } = useCategoryGrowth(category.id)
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return (
    <div className="flex flex-col gap-4">
      <InviteLiveStatus category={category} saved={data.invite} />
      <InviteForm key={JSON.stringify(data.invite)} category={category} saved={data.invite} />
      <InviteLog categoryId={category.id} />
      <JoinActivityLog categoryId={category.id} />
    </div>
  )
}

function InviteForm({ category, saved }: { category: CategoryView; saved: InviteSettings }) {
  const [draft, setDraft] = useState(saved)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [backfilling, setBackfilling] = useState(false)
  const { data: accounts } = useAccounts()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const ja = draft.joinActivity

  const set = (patch: Partial<InviteSettings>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setErrors({})
  }
  const setJa = (patch: Partial<InviteSettings['joinActivity']>) => setDraft((d) => ({ ...d, joinActivity: { ...d.joinActivity, ...patch } }))

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (draft.enabled && !draft.target.trim()) return setErrors({ inviteTarget: 'Укажите, куда приглашать' })
    setSaving(true)
    try {
      await api.updateCategoryGrowth(category.id, { invite: draft })
      await revalidate('category-growth')
      toast.success('Инвайт сохранён')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function backfill() {
    setBackfilling(true)
    try {
      const r = await api.inviteExistingLeads(category.id, 7)
      await revalidate('invite-tasks')
      toast.success(`В очередь инвайта добавлено: ${formatNumber(r.queued)}`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBackfilling(false)
    }
  }

  const senders = category.delivery.senderAccountIds.length

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <SaveBar dirty={dirty} saving={saving} onReset={() => (setDraft(saved), setErrors({}))} />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section
          title={<SectionTitle icon={UserPlusIcon}>Инвайтинг</SectionTitle>}
          description="Укажите ссылку на ваш чат, группу или канал — аккаунты пригласят туда людей, которые проявили интерес к теме категории в других чатах"
          actions={
            saved.enabled ? (
              <Button type="button" variant="outline" size="sm" onClick={backfill} disabled={backfilling}>
                {backfilling ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
                Пригласить заявки за 7 дней
              </Button>
            ) : undefined
          }
        >
          <FieldGroup className="p-4">
            <Field orientation="horizontal">
              <Switch id="inv-enabled" checked={draft.enabled} onCheckedChange={(v) => set({ enabled: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="inv-enabled">Приглашать заинтересованных</FieldLabel>
                <FieldDescription>
                  Каждый автор сообщения, прошедшего фильтры и AI-проверку категории, попадает в очередь инвайта. Задачи выполняются по очереди с паузой и
                  дневным лимитом на аккаунт.
                </FieldDescription>
              </div>
            </Field>
            <Field data-invalid={!!errors.inviteTarget || undefined}>
              <FieldLabel htmlFor="inv-target">Ссылка на чат, группу или канал</FieldLabel>
              <Input id="inv-target" value={draft.target} onChange={(e) => set({ target: e.target.value })} placeholder="@my_channel или https://t.me/+AbCdEf" aria-invalid={!!errors.inviteTarget || undefined} />
              {errors.inviteTarget ? <FieldError>{errors.inviteTarget}</FieldError> : <FieldDescription>Канал или чат. Для прямого добавления инвайтер должен состоять в нём, а в чате должно быть разрешено добавлять участников (в канал — только админом).</FieldDescription>}
            </Field>
            <FieldSet>
              <FieldLegend variant="label">Как приглашать</FieldLegend>
              <ToggleGroup variant="outline" value={[draft.mode]} onValueChange={(v) => v[0] && set({ mode: v[0] as 'add' | 'link' })} className="w-full">
                <ToggleGroupItem value="link" className="flex-1">
                  Ссылкой в ЛС
                </ToggleGroupItem>
                <ToggleGroupItem value="add" className="flex-1">
                  Добавить напрямую
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {draft.mode === 'link'
                  ? 'Аккаунт пишет автору личное сообщение со ссылкой. Работает всегда, но это ещё одно сообщение в ЛС.'
                  : 'Аккаунт добавляет пользователя в чат. Telegram не даст добавить тех, кто запретил приглашения, — такие задачи пропускаются.'}
              </FieldDescription>
            </FieldSet>
            {draft.mode === 'link' && (
              <Field data-invalid={!!errors.linkMessage || undefined}>
                <FieldLabel htmlFor="inv-msg">Текс���� приглашения</FieldLabel>
                <Textarea id="inv-msg" rows={3} value={draft.linkMessage} onChange={(e) => set({ linkMessage: e.target.value })} aria-invalid={!!errors.linkMessage || undefined} />
                {errors.linkMessage ? <FieldError>{errors.linkMessage}</FieldError> : <FieldDescription>{'{first_name}'}, {'{name}'}, {'{username}'}, {'{link}'} подставятся.</FieldDescription>}
              </Field>
            )}
            <Field orientation="horizontal">
              <Switch id="inv-buy" checked={draft.onlyWantsToBuy} onCheckedChange={(v) => set({ onlyWantsToBuy: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="inv-buy">Только тех, кто хочет купить</FieldLabel>
                <FieldDescription>Нужна включённая AI-сортировка на вкладке «Сортировка лидов».</FieldDescription>
              </div>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="inv-limit">Лимит на аккаунт в сутки</FieldLabel>
                <NumberField
                  id="inv-limit"
                  value={draft.dailyLimitPerAccount}
                  onChange={(v) => set({ dailyLimitPerAccount: Math.max(1, Math.min(draft.mode === 'add' ? MAX_ADD_PER_ACCOUNT_DAILY : 200, v)) })}
                />
                {draft.mode === 'add' && (
                  <FieldDescription>Прямое добавление: не больше {MAX_ADD_PER_ACCOUNT_DAILY} в сутки, безопаснее 2–3 — иначе аккаунт ограничат.</FieldDescription>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="inv-delay">Пауза между инвайтами, мин</FieldLabel>
                <NumberField id="inv-delay" value={draft.delayMinutes} onChange={(v) => set({ delayMinutes: Math.min(1440, v) })} />
              </Field>
            </div>
            <RolesExplainer />
            <CategoryAccountsPicker
              id="inv-accounts"
              title="Технические аккаунты-инвайтеры"
              description={`Им нужно состоять только в целевом чате — в чаты-источники вступать не надо. Слетел инвайтер — подключите новый и отметьте здесь, очередь продолжится. ${
                senders ? 'Не выбраны — приглашают сендеры категории.' : 'Не выбраны — приглашает сборщик, который нашёл автора.'
              }`}
              accounts={accounts}
              value={draft.accountIds}
              onChange={(ids) => set({ accountIds: ids })}
              emptyHint="Нет подключённых аккаунтов."
            />
            <FieldSet>
              <FieldLegend variant="label">Авторы без @username</FieldLegend>
              <ToggleGroup variant="outline" value={[draft.noUsername]} onValueChange={(v) => v[0] && set({ noUsername: v[0] as InviteSettings['noUsername'] })} className="w-full">
                <ToggleGroupItem value="collector" className="flex-1">
                  Добавляет сборщик
                </ToggleGroupItem>
                <ToggleGroupItem value="skip" className="flex-1">
                  Пропускать
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {draft.noUsername === 'collector'
                  ? 'Человека без @username Telegram показывает только аккаунту, который видел его сообщение. Такого автора пригласит сам сборщик — в пределах того же дневного лимита.'
                  : 'В очередь попадают только авторы с @username. Сборщики только читают чаты и не рискуют — приглашают одни технические аккаунты.'}
              </FieldDescription>
            </FieldSet>
          </FieldGroup>
        </Section>

        <Section title={<SectionTitle icon={EyeIcon}>Активность после вступления</SectionTitle>} description="Аккаунт ведёт себя как живой участник сразу после вступления в чат каталога">
          <FieldGroup className="p-4">
            <Field orientation="horizontal">
              <Switch id="ja-enabled" checked={ja.enabled} onCheckedChange={(v) => setJa({ enabled: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="ja-enabled">Включить для чатов категории</FieldLabel>
                <FieldDescription>Срабатывает один раз на каждое вступление за последние 3 дня.</FieldDescription>
              </div>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="ja-delay">Через сколько минут</FieldLabel>
                <NumberField id="ja-delay" value={ja.delayMinutes} onChange={(v) => setJa({ delayMinutes: Math.min(1440, v) })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="ja-views">Просмотреть постов</FieldLabel>
                <NumberField id="ja-views" value={ja.viewPosts} onChange={(v) => setJa({ viewPosts: Math.min(50, v) })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="ja-react">Шанс реакции на пост, %</FieldLabel>
                <NumberField id="ja-react" value={ja.reactProbability} onChange={(v) => setJa({ reactProbability: Math.min(100, v) })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="ja-reactions">Реакции</FieldLabel>
                <Input
                  id="ja-reactions"
                  value={ja.reactions.join(' ')}
                  onChange={(e) => setJa({ reactions: e.target.value.split(/\s+/).filter(Boolean) })}
                  placeholder="👍 🔥 ❤"
                  className="max-w-48"
                />
              </Field>
            </div>
            <FieldDescription>Реакции, запрещённые в чате, пропускаются молча.</FieldDescription>
            <Field orientation="horizontal">
              <Switch id="ja-comment" checked={ja.commentEnabled} onCheckedChange={(v) => setJa({ commentEnabled: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="ja-comment">Написать сообщение в чат</FieldLabel>
                <FieldDescription>Короткое сообщение по теме последних сообщений. Только в группах — не в каналах.</FieldDescription>
              </div>
            </Field>
            {ja.commentEnabled && (
              <>
                <Field>
                  <FieldLabel htmlFor="ja-prob">Шанс сообщения, %</FieldLabel>
                  <NumberField id="ja-prob" value={ja.commentProbability} onChange={(v) => setJa({ commentProbability: Math.min(100, v) })} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ja-prompt">Промпт</FieldLabel>
                  <Textarea id="ja-prompt" rows={3} value={ja.commentPrompt} onChange={(e) => setJa({ commentPrompt: e.target.value })} />
                </Field>
                <Field data-invalid={!!errors.joinModel || undefined}>
                  <FieldLabel htmlFor="ja-model">Модель</FieldLabel>
                  <ModelPicker id="ja-model" value={ja.model} onChange={(v) => setJa({ model: v })} invalid={!!errors.joinModel} />
                  {errors.joinModel && <FieldError>{errors.joinModel}</FieldError>}
                </Field>
              </>
            )}
          </FieldGroup>
        </Section>
      </div>
      <ChatAuthorsSection value={draft.chatAuthors} onChange={(chatAuthors) => set({ chatAuthors })} />
    </form>
  )
}

const INVITE_FLOW = [
  { icon: UsersIcon, title: 'Сборщики', text: 'состоят в чатах-источниках и только читают' },
  { icon: ListIcon, title: 'Очередь', text: 'каждый живой автор попадает сюда один раз' },
  { icon: UserPlusIcon, title: 'Инвайтеры', text: 'состоят только в вашем чате и приглашают' },
]

function RolesExplainer() {
  return (
    <ol className="grid gap-2 rounded-lg border bg-muted/40 p-3 sm:grid-cols-3" aria-label="Как устроен инвайтинг">
      {INVITE_FLOW.map(({ icon: Icon, title, text }) => (
        <li key={title} className="flex items-start gap-2">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="flex flex-col">
            <span className="text-sm font-medium">{title}</span>
            <span className="text-xs leading-relaxed text-pretty text-muted-foreground">{text}</span>
          </div>
        </li>
      ))}
    </ol>
  )
}

function ChatAuthorsSection({ value, onChange }: { value: InviteSettings['chatAuthors']; onChange: (v: InviteSettings['chatAuthors']) => void }) {
  const [text, setText] = useState(value.chats.join('\n'))
  const set = (patch: Partial<InviteSettings['chatAuthors']>) => onChange({ ...value, ...patch })
  return (
    <Section
      title={<SectionTitle icon={UsersIcon}>Все, кто пишет в тематических чатах</SectionTitle>}
      description="Для чатов, где каждый участник — ваш клиент (чат курорта, района, сообщества). Ключевые слова и AI не нужны: приглашаются все живые авторы."
    >
      <FieldGroup className="p-4">
        <Field orientation="horizontal">
          <Switch id="ca-enabled" checked={value.enabled} onCheckedChange={(v) => set({ enabled: !!v })} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="ca-enabled">Приглашать всех авторов из этих чатов</FieldLabel>
            <FieldDescription>
              Каждый человек попадает в очередь один раз. Свои аккаунты, боты, каналы и заблокированные авторы пропускаются. Работает, только когда инвайтинг выше включён.
            </FieldDescription>
          </div>
        </Field>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="ca-chats">Чаты-источники</FieldLabel>
            <Textarea
              id="ca-chats"
              rows={6}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                set({ chats: [...new Set(e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean))] })
              }}
              placeholder={'@krasnaya_polyana_chat\nhttps://t.me/rosa_khutor_chat'}
              className="font-mono text-sm"
            />
            <FieldDescription>
              По одному на строку. В этих чатах состоят только сборщики — аккаунты, которые мониторят чаты категории. Инвайтерам вступать сюда не нужно.
            </FieldDescription>
          </Field>
          <div className="flex flex-col gap-4">
            <Field orientation="horizontal">
              <Switch id="ca-links" checked={value.skipLinks} onCheckedChange={(v) => set({ skipLinks: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="ca-links">Пропускать сообщения со ссылками</FieldLabel>
                <FieldDescription>Ссылки и @упоминания обычно оставляют продавцы, инструкторы и реклама.</FieldDescription>
              </div>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="ca-min">Мин. длина сообщения</FieldLabel>
                <NumberField id="ca-min" value={value.minLength} onChange={(v) => set({ minLength: Math.min(200, v) })} />
                <FieldDescription>Отсекает «+» и «спасибо».</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="ca-hours">Смотреть за, часов</FieldLabel>
                <NumberField id="ca-hours" value={value.lookbackHours} onChange={(v) => set({ lookbackHours: Math.max(1, Math.min(336, v)) })} />
                <FieldDescription>Свежие авторы охотнее принимают приглашение.</FieldDescription>
              </Field>
            </div>
          </div>
        </div>
      </FieldGroup>
    </Section>
  )
}

export function InviteLog({ categoryId }: { categoryId?: string }) {
  const showCategory = !categoryId
  const [status, setStatus] = useState<InviteStatus | undefined>()
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useInviteTasks({ categoryId, status, page })
  async function retry(id: string) {
    try {
      await api.retryInviteTask(id)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section title="Очередь инвайта" bodyClassName="p-0">
      <Toolbar>
        <FilterSelect
          label="Статус"
          value={status}
          onChange={(v) => (setStatus(v as InviteStatus | undefined), setPage(1))}
          options={(Object.keys(INVITE_STATUS) as InviteStatus[]).map((k) => ({ value: k, label: INVITE_STATUS[k].label }))}
          allLabel="Любой статус"
        />
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Автор</TableHead>
            {showCategory && <TableHead>Категория</TableHead>}
            <TableHead>Куда</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead>Аккаунт</TableHead>
            <TableHead>Когда</TableHead>
            <TableHead className="w-10">
              <span className="sr-only">Действия</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={showCategory ? 7 : 6} rows={4} />
          ) : !data?.items.length ? (
            <TableEmptyRow cols={showCategory ? 7 : 6}>Задач инвайта пока нет</TableEmptyRow>
          ) : (
            data.items.map((t) => (
              <TableRow key={t.id} className="align-top">
                <TableCell>
                  <div className="font-medium">{t.authorName || 'Без имени'}</div>
                  <div className="text-xs text-muted-foreground">
                    {t.authorUsername ? `@${t.authorUsername} · ` : ''}
                    {t.source === 'chat' ? 'писал в чате' : 'заявка'}
                  </div>
                </TableCell>
                {showCategory && <TableCell className="text-sm">{t.categoryName ?? '—'}</TableCell>}
                <TableCell className="max-w-48 truncate text-sm">
                  {t.target}
                  <div className="text-xs text-muted-foreground">{t.mode === 'add' ? 'добавить' : 'ссылкой'}</div>
                </TableCell>
                <TableCell className="max-w-64">
                  <Pill className={INVITE_STATUS[t.status].className}>{INVITE_STATUS[t.status].label}</Pill>
                  {t.error && <p className="mt-1 text-xs text-pretty text-muted-foreground">{humanizeError(t.error)}</p>}
                </TableCell>
                <TableCell className="text-sm">{t.accountName ?? '—'}</TableCell>
                <TableCell className="text-sm">
                  <RelativeTime iso={t.doneAt ?? t.nextAttemptAt} />
                </TableCell>
                <TableCell>
                  {(t.status === 'failed' || t.status === 'skipped') && (
                    <Button variant="ghost" size="icon-sm" aria-label="Повторить" onClick={() => retry(t.id)}>
                      <RotateCcwIcon />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {data && data.total > data.pageSize && <TablePagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
    </Section>
  )
}

function JoinActivityLog({ categoryId }: { categoryId: string }) {
  const { data } = useJoinActivity(categoryId)
  if (!data?.length) return null
  return (
    <Section title="Активность после вступления" description="Последние 50 вступлений с активностью" bodyClassName="p-0">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Чат</TableHead>
            <TableHead>Аккаунт</TableHead>
            <TableHead>Что сделано</TableHead>
            <TableHead>Когда</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((r) => (
            <TableRow key={`${r.catalogChatId}-${r.accountName}`}>
              <TableCell className="max-w-56 truncate">{r.chatTitle}</TableCell>
              <TableCell>{r.accountName}</TableCell>
              <TableCell className="text-sm text-muted-foreground">{r.note ?? 'выполняется…'}</TableCell>
              <TableCell className="text-sm">
                <RelativeTime iso={r.activityAt} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  )
}
