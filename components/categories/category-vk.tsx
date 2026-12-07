'use client'

import { useState } from 'react'
import Link from 'next/link'
import { MessageSquareReplyIcon, PlusIcon, RssIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ErrorState, TableEmptyRow } from '@/components/shared/data-states'
import { ModelPicker } from '@/components/shared/model-picker'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { Pill } from '@/components/growth/labels'
import { api, errorMessage, revalidate, useCategoryGrowth, useVkAccounts, useVkSources } from '@/lib/api/hooks'
import { ServiceError, type CategoryView } from '@/lib/api/service'
import type { VkSettings } from '@/lib/growth-settings'
import { formatNumber } from '@/lib/format'
import { NumberField, SaveBar, SectionTitle } from './growth-save-bar'

export function CategoryVkTab({ category }: { category: CategoryView }) {
  const { data, error, mutate } = useCategoryGrowth(category.id)
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return (
    <div className="flex flex-col gap-4">
      <VkForm key={JSON.stringify(data.vk)} categoryId={category.id} saved={data.vk} />
      <VkSourcesSection categoryId={category.id} />
    </div>
  )
}

function VkForm({ categoryId, saved }: { categoryId: string; saved: VkSettings }) {
  const [draft, setDraft] = useState(saved)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const { data: accounts } = useVkAccounts()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const set = (patch: Partial<VkSettings>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setErrors({})
  }
  const has = (role: 'parser' | 'sender' | 'spammer') => !!accounts?.some((a) => a.status === 'active' && a.roles.includes(role))

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      await api.updateCategoryGrowth(categoryId, { vk: draft })
      await revalidate('category-growth')
      toast.success('Настройки ВКонтакте сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-4">
      <SaveBar dirty={dirty} saving={saving} onReset={() => (setDraft(saved), setErrors({}))} />
      {accounts && !has('parser') && (
        <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-pretty">
          Нет активного VK-аккаунта с ролью «Парсер» — группы не будут читаться.{' '}
          <Link href="/vk" className="font-medium underline underline-offset-4">
            Добавьте токен ВКонтакте
          </Link>
          .
        </p>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Section title={<SectionTitle icon={RssIcon}>Парсинг групп</SectionTitle>} description="Новые посты и комментарии проходят ключевые слова категории">
          <FieldGroup className="p-4">
            <Field orientation="horizontal">
              <Switch id="vk-enabled" checked={draft.enabled} onCheckedChange={(v) => set({ enabled: !!v })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="vk-enabled">Искать лидов ВКонтакте</FieldLabel>
                <FieldDescription>Используются ключевые слова, маски и стоп-слова этой категории.</FieldDescription>
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="vk-poll">Опрашивать группы раз в, мин</FieldLabel>
              <NumberField id="vk-poll" value={draft.pollMinutes} onChange={(v) => set({ pollMinutes: Math.max(2, Math.min(1440, v)) })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="vk-check">AI-проверка лида</FieldLabel>
              <Textarea
                id="vk-check"
                rows={4}
                value={draft.checkPrompt}
                onChange={(e) => set({ checkPrompt: e.target.value })}
                placeholder="isLead = true, если автор ищет или хочет купить наш товар или услугу. Реклама, продавцы и флуд — false."
              />
              <FieldDescription>Пусто — без AI, только ключевые слова.</FieldDescription>
            </Field>
            <Field data-invalid={!!errors.vkModel || undefined}>
              <FieldLabel htmlFor="vk-model">Модель</FieldLabel>
              <ModelPicker id="vk-model" value={draft.model} onChange={(v) => set({ model: v })} invalid={!!errors.vkModel} />
              {errors.vkModel ? <FieldError>{errors.vkModel}</FieldError> : <FieldDescription>Для проверки и AI-ответов. Пусто — по умолчанию.</FieldDescription>}
            </Field>
          </FieldGroup>
        </Section>

        <Section title={<SectionTitle icon={MessageSquareReplyIcon}>Ответ лиду</SectionTitle>} description="Сендер пишет в личные сообщения, чаттер — комментарием под постом">
          <FieldGroup className="p-4">
            <FieldSet>
              <FieldLegend variant="label">Как отвечать</FieldLegend>
              <ToggleGroup variant="outline" value={[draft.replyMode]} onValueChange={(v) => v[0] && set({ replyMode: v[0] as VkSettings['replyMode'] })} className="w-full">
                <ToggleGroupItem value="none" className="flex-1">
                  Не отвечать
                </ToggleGroupItem>
                <ToggleGroupItem value="dm" className="flex-1">
                  В ЛС
                </ToggleGroupItem>
                <ToggleGroupItem value="comment" className="flex-1">
                  Комментарием
                </ToggleGroupItem>
              </ToggleGroup>
              {draft.replyMode === 'dm' && (
                <FieldDescription>
                  Нужен VK-аккаунт с ролью «Сендер». ВКонтакте не даёт писать тем, кто закрыл личные сообщения, — такие лиды получат статус «Ошибка ответа».
                  {accounts && !has('sender') && <span className="text-destructive"> Сендеров сейчас нет.</span>}
                </FieldDescription>
              )}
              {draft.replyMode === 'comment' && (
                <FieldDescription>
                  Нужен VK-аккаунт с ролью «Чаттер». Отвечает на комментарий автора или под его постом.
                  {accounts && !has('spammer') && <span className="text-destructive"> Чаттеров сейчас нет.</span>}
                </FieldDescription>
              )}
            </FieldSet>
            {draft.replyMode !== 'none' && (
              <>
                <FieldSet>
                  <FieldLegend variant="label">Текст</FieldLegend>
                  <ToggleGroup variant="outline" value={[draft.replySource]} onValueChange={(v) => v[0] && set({ replySource: v[0] as 'template' | 'ai' })} className="w-full">
                    <ToggleGroupItem value="template" className="flex-1">
                      Шаблон
                    </ToggleGroupItem>
                    <ToggleGroupItem value="ai" className="flex-1">
                      Нейросеть
                    </ToggleGroupItem>
                  </ToggleGroup>
                </FieldSet>
                {draft.replySource === 'template' ? (
                  <Field data-invalid={!!errors.vkTemplate || undefined}>
                    <FieldLabel htmlFor="vk-template">Шаблон</FieldLabel>
                    <Textarea id="vk-template" rows={3} value={draft.template} onChange={(e) => set({ template: e.target.value })} aria-invalid={!!errors.vkTemplate || undefined} />
                    {errors.vkTemplate ? <FieldError>{errors.vkTemplate}</FieldError> : <FieldDescription>{'{first_name}'} и {'{name}'} подставятся.</FieldDescription>}
                  </Field>
                ) : (
                  <Field>
                    <FieldLabel htmlFor="vk-prompt">Промпт ответа</FieldLabel>
                    <Textarea id="vk-prompt" rows={4} value={draft.prompt} onChange={(e) => set({ prompt: e.target.value })} />
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor="vk-limit">Ответов за 24 часа</FieldLabel>
                  <NumberField id="vk-limit" value={draft.dailyLimit} onChange={(v) => set({ dailyLimit: Math.min(10_000, v) })} />
                  <FieldDescription>0 — без лимита. Держите лимит низким: ВКонтакте быстро ограничивает массовые сообщения.</FieldDescription>
                </Field>
              </>
            )}
          </FieldGroup>
        </Section>
      </div>
    </form>
  )
}

function VkSourcesSection({ categoryId }: { categoryId: string }) {
  const { data, error, mutate } = useVkSources(categoryId)
  const [text, setText] = useState('')
  const [comments, setComments] = useState(true)
  const [adding, setAdding] = useState(false)

  async function add() {
    setAdding(true)
    try {
      const r = await api.addVkSources(categoryId, { text, includeComments: comments })
      await mutate()
      setText('')
      toast.success(`Добавлено групп: ${formatNumber(r.added)}`, r.invalid.length ? { description: `Не распознаны: ${r.invalid.slice(0, 5).join(', ')}` } : undefined)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setAdding(false)
    }
  }

  async function update(id: string, input: { includeComments?: boolean; status?: 'active' | 'paused' }) {
    try {
      await api.updateVkSource(id, input)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  async function remove(id: string) {
    try {
      await api.deleteVkSource(id)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <Section title="Группы ВКонтакте" description="Откуда брать посты и комментарии" bodyClassName="p-0">
      <div className="flex flex-col gap-3 border-b p-4">
        <Field>
          <FieldLabel htmlFor="vk-sources">Ссылки на группы</FieldLabel>
          <Textarea id="vk-sources" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={'https://vk.com/club123456\nhttps://vk.com/barakholka_spb\nmy_group'} />
          <FieldDescription>По одной в строке или через запятую. Группы должны быть открытыми.</FieldDescription>
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={comments} onCheckedChange={(v) => setComments(!!v)} />
            Читать и комментарии
          </label>
          <Button type="button" size="sm" onClick={add} disabled={adding || !text.trim()}>
            {adding ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
            Добавить группы
          </Button>
        </div>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Группа</TableHead>
            <TableHead>Состояние</TableHead>
            <TableHead>Комментарии</TableHead>
            <TableHead className="text-right">Лидов</TableHead>
            <TableHead>Проверена</TableHead>
            <TableHead className="w-10">
              <span className="sr-only">Действия</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!data ? (
            <TableEmptyRow cols={6}>Загрузка…</TableEmptyRow>
          ) : !data.length ? (
            <TableEmptyRow cols={6}>Групп пока нет</TableEmptyRow>
          ) : (
            data.map((s) => (
              <TableRow key={s.id} className="align-top">
                <TableCell>
                  <a href={`https://vk.com/${s.screenName}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                    {s.title ?? s.screenName}
                  </a>
                  <div className="text-xs text-muted-foreground">{s.screenName}</div>
                </TableCell>
                <TableCell className="max-w-64">
                  <label className="flex items-center gap-2 text-sm">
                    <Switch size="sm" checked={s.status !== 'paused'} onCheckedChange={(v) => update(s.id, { status: v ? 'active' : 'paused' })} aria-label="Читать группу" />
                    {s.status === 'error' ? <Pill className="bg-destructive/10 text-destructive">Ошибка</Pill> : s.status === 'paused' ? 'На паузе' : 'Читается'}
                  </label>
                  {s.lastError && <p className="mt-1 text-xs text-pretty text-muted-foreground">{s.lastError}</p>}
                </TableCell>
                <TableCell>
                  <Switch size="sm" checked={s.includeComments} onCheckedChange={(v) => update(s.id, { includeComments: !!v })} aria-label="Читать комментарии" />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatNumber(s.leads)}</TableCell>
                <TableCell className="text-sm">
                  <RelativeTime iso={s.lastCheckedAt} />
                </TableCell>
                <TableCell>
                  <Button variant="ghost" size="icon-sm" aria-label={`Удалить ${s.screenName}`} onClick={() => remove(s.id)}>
                    <Trash2Icon />
                  </Button>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </Section>
  )
}
