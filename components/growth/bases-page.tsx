'use client'

import { useState } from 'react'
import { DatabaseIcon, MegaphoneIcon, PencilIcon, PlusIcon, SearchIcon, Trash2Icon, UploadIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useBaseCampaigns, useBaseEntries, useCampaignTargets, useLeadBases } from '@/lib/api/hooks'
import type { BaseCampaign, BaseHit, InviteStatus, LeadBase } from '@/lib/api/growth'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import { CampaignDialog } from './campaign-dialog'
import { INVITE_STATUS, Pill } from './labels'

const KIND_LABEL = { username: '@username', phone: 'Телефон', user_id: 'Telegram ID' } as const

export function BasesPage() {
  return (
    <>
      <PageHeader title="Базы и рассылки" description="Свои базы контактов: проверка лидов по базе, рассылка и инвайт по базе с отдельным промптом." />
      <PageBody>
        <LookupCard />
        <Tabs defaultValue="bases" className="gap-4">
          <TabsList>
            <TabsTrigger value="bases">Базы</TabsTrigger>
            <TabsTrigger value="campaigns">Рассылки по базе</TabsTrigger>
          </TabsList>
          <TabsContent value="bases">
            <BasesTab />
          </TabsContent>
          <TabsContent value="campaigns">
            <CampaignsTab />
          </TabsContent>
        </Tabs>
      </PageBody>
    </>
  )
}

function LookupCard() {
  const [value, setValue] = useState('')
  const [hits, setHits] = useState<BaseHit[] | null>(null)
  const [pending, setPending] = useState(false)
  async function lookup(e: React.FormEvent) {
    e.preventDefault()
    if (!value.trim()) return
    setPending(true)
    try {
      setHits(await api.searchInBases(value))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }
  return (
    <Section title="Проверка по базе" description="Номер телефона в любом формате, @username или Telegram ID">
      <form onSubmit={lookup} className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap gap-2">
          <label htmlFor="lookup" className="sr-only">
            Что проверить
          </label>
          <Input id="lookup" value={value} onChange={(e) => (setValue(e.target.value), setHits(null))} placeholder="+7 900 123-45-67 или @username" className="max-w-sm" />
          <Button type="submit" disabled={pending || !value.trim()}>
            {pending ? <Spinner data-icon="inline-start" /> : <SearchIcon data-icon="inline-start" />}
            Проверить
          </Button>
        </div>
        {hits && (
          <div aria-live="polite">
            {!hits.length ? (
              <p className="text-sm text-muted-foreground">Не найден ни в одной базе.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {hits.map((h) => (
                  <li key={`${h.baseId}-${h.kind}-${h.value}`} className="flex flex-wrap items-baseline gap-2">
                    <Pill className="bg-warning/15 text-foreground">{h.baseName}</Pill>
                    <span className="font-mono text-xs">{h.value}</span>
                    {h.note && <span className="text-muted-foreground">{h.note}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </form>
    </Section>
  )
}

function BasesTab() {
  const { data: bases, error, mutate } = useLeadBases()
  const [selected, setSelected] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const current = bases?.find((b) => b.id === selected) ?? bases?.[0] ?? null

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setCreating(true)
    try {
      const b = await api.saveLeadBase(null, { name, note: '' })
      await mutate()
      setSelected(b.id)
      setName('')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setCreating(false)
    }
  }

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[18rem_1fr]">
      <Section title="Базы" bodyClassName="p-0">
        <form onSubmit={create} className="flex gap-2 border-b p-3">
          <label htmlFor="new-base" className="sr-only">
            Название новой базы
          </label>
          <Input id="new-base" value={name} onChange={(e) => setName(e.target.value)} placeholder="Новая база" />
          <Button type="submit" size="icon" aria-label="Создать базу" disabled={creating || !name.trim()}>
            {creating ? <Spinner /> : <PlusIcon />}
          </Button>
        </form>
        {!bases ? (
          <Skeleton className="m-3 h-24" />
        ) : !bases.length ? (
          <p className="p-4 text-sm text-muted-foreground">Баз пока нет — создайте первую.</p>
        ) : (
          <ul className="flex flex-col p-1.5">
            {bases.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => setSelected(b.id)}
                  aria-current={current?.id === b.id || undefined}
                  className={cn('flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-muted/60', current?.id === b.id && 'bg-primary/10')}
                >
                  <span className="text-sm font-medium">{b.name}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatNumber(b.counts.phone)} тел. · {formatNumber(b.counts.username)} @ · {formatNumber(b.counts.user_id)} ID
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {current ? <BaseDetail key={current.id} base={current} onDeleted={() => setSelected(null)} /> : bases?.length === 0 ? (
        <Section>
          <EmptyState icon={DatabaseIcon} title="Нет баз" description="База — это список телефонов, @username или Telegram ID: клиенты, чёрный список, контакты для рассылки." />
        </Section>
      ) : null}
    </div>
  )
}

function BaseDetail({ base, onDeleted }: { base: LeadBase; onDeleted: () => void }) {
  const [text, setText] = useState('')
  const [adding, setAdding] = useState(false)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ name: base.name, note: base.note })
  const { data, isLoading, mutate } = useBaseEntries(base.id, { search, page })

  async function add() {
    setAdding(true)
    try {
      const r = await api.addBaseEntries(base.id, text)
      await Promise.all([mutate(), revalidate('lead-bases')])
      setText('')
      toast.success(`Добавлено: ${formatNumber(r.added)}`, {
        description: [r.duplicates ? `уже были: ${formatNumber(r.duplicates)}` : '', r.invalid.length ? `не распознаны: ${r.invalid.slice(0, 3).join(', ')}` : ''].filter(Boolean).join(' · ') || undefined,
      })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setAdding(false)
    }
  }

  async function saveMeta(e: React.FormEvent) {
    e.preventDefault()
    try {
      await api.saveLeadBase(base.id, draft)
      await revalidate('lead-bases')
      setEditing(false)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  async function removeEntry(id: string) {
    try {
      await api.deleteBaseEntry(id)
      await Promise.all([mutate(), revalidate('lead-bases')])
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Section
        title={base.name}
        description={base.note || 'Используется для проверки лидов и рассылок'}
        actions={
          <div className="flex gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Переименовать базу" onClick={() => setEditing((v) => !v)}>
              <PencilIcon />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Удалить базу" onClick={() => setConfirm(true)}>
              <Trash2Icon />
            </Button>
          </div>
        }
      >
        {editing && (
          <form onSubmit={saveMeta} className="grid gap-3 border-b p-4 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
            <Field>
              <FieldLabel htmlFor="base-name">Название</FieldLabel>
              <Input id="base-name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
            </Field>
            <Field>
              <FieldLabel htmlFor="base-note">Заметка</FieldLabel>
              <Input id="base-note" value={draft.note} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} />
            </Field>
            <Button type="submit" size="sm">
              Сохранить
            </Button>
          </form>
        )}
        <div className="flex flex-col gap-3 p-4">
          <Field>
            <FieldLabel htmlFor="base-paste">Добавить записи</FieldLabel>
            <Textarea id="base-paste" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'+7 900 123-45-67; Иван, купил в мае\n@ivan_petrov\nhttps://t.me/anna\nid:123456789'} className="font-mono text-xs" />
            <FieldDescription>По одной записи в строке. После «;», «,» или табуляции — заметка. Можно вставить столбцы из Excel.</FieldDescription>
          </Field>
          <Button type="button" size="sm" className="self-start" onClick={add} disabled={adding || !text.trim()}>
            {adding ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
            Загрузить
          </Button>
        </div>
      </Section>

      <Section bodyClassName="p-0">
        <Toolbar>
          <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Поиск по базе" className="max-w-xs" />
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{data ? `${formatNumber(data.total)} записей` : ''}</span>
        </Toolbar>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Тип</TableHead>
              <TableHead>Значение</TableHead>
              <TableHead>Заметка</TableHead>
              <TableHead>Добавлена</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Действия</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && !data ? (
              <TableSkeletonRows cols={5} rows={5} />
            ) : !data?.items.length ? (
              <TableEmptyRow cols={5}>{search ? 'Ничего не найдено' : 'База пуста — загрузите записи выше'}</TableEmptyRow>
            ) : (
              data.items.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="text-xs text-muted-foreground">{KIND_LABEL[e.kind]}</TableCell>
                  <TableCell className="font-mono text-xs">{e.kind === 'username' ? `@${e.value}` : e.kind === 'phone' ? `+${e.value}` : e.value}</TableCell>
                  <TableCell className="max-w-64 truncate text-sm">{e.note}</TableCell>
                  <TableCell className="text-sm">
                    <RelativeTime iso={e.createdAt} />
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon-sm" aria-label={`Удалить ${e.value}`} onClick={() => removeEntry(e.id)}>
                      <Trash2Icon />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {data && data.total > data.pageSize && <TablePagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} />}
      </Section>

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Удалить базу «${base.name}»?`}
        description="Все записи и рассылки по этой базе удалятся. Категории перестанут проверять лидов по ней."
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          await api.deleteLeadBase(base.id)
          await revalidate('lead-bases', 'base-campaigns')
          onDeleted()
        }}
      />
    </div>
  )
}

function CampaignsTab() {
  const { data: campaigns, error, mutate } = useBaseCampaigns()
  const { data: bases } = useLeadBases()
  const [editing, setEditing] = useState<BaseCampaign | null | 'new'>(null)
  const [selected, setSelected] = useState<string | null>(null)

  async function toggle(c: BaseCampaign, on: boolean) {
    try {
      await api.saveBaseCampaign(c.id, { ...c, enabled: on })
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  async function remove(id: string) {
    try {
      await api.deleteBaseCampaign(id)
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Рассылки"
        description="Сообщения или приглашения по контактам базы"
        actions={
          <Button size="sm" onClick={() => setEditing('new')} disabled={!bases?.length}>
            <PlusIcon data-icon="inline-start" />
            Новая рассылка
          </Button>
        }
        bodyClassName="p-0"
      >
        {!campaigns ? (
          <Skeleton className="m-4 h-24" />
        ) : !campaigns.length ? (
          <EmptyState icon={MegaphoneIcon} title="Рассылок нет" description={bases?.length ? 'Создайте рассылку: выберите базу, аккаунты и текст.' : 'Сначала создайте базу и загрузите в неё контакты.'} />
        ) : (
          <ul className="divide-y">
            {campaigns.map((c) => {
              const total = c.stats.pending + c.stats.done + c.stats.failed + c.stats.skipped
              return (
                <li key={c.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', selected === c.id && 'bg-primary/5')}>
                  <Switch checked={c.enabled} onCheckedChange={(v) => toggle(c, !!v)} aria-label={`Рассылка «${c.name}» ${c.enabled ? 'включена' : 'выключена'}`} />
                  <button type="button" className="flex min-w-0 flex-1 flex-col text-left" onClick={() => setSelected(c.id)}>
                    <span className="text-sm font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {c.mode === 'invite' ? `Инвайт в ${c.target}` : c.prompt.trim() ? 'Сообщение от AI' : 'Сообщение по шаблону'} · база «{c.baseName}» · {c.accountIds.length} акк.
                    </span>
                  </button>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatNumber(c.stats.done)} из {formatNumber(total)}
                    {c.stats.failed + c.stats.skipped > 0 && ` · пропущено ${formatNumber(c.stats.failed + c.stats.skipped)}`}
                  </span>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label="Изменить рассылку" onClick={() => setEditing(c)}>
                      <PencilIcon />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Удалить рассылку" onClick={() => remove(c.id)}>
                      <Trash2Icon />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Section>
      {selected && <CampaignTargets campaignId={selected} />}
      {editing && bases && (
        <CampaignDialog campaign={editing === 'new' ? null : editing} bases={bases} open onOpenChange={(o) => !o && setEditing(null)} />
      )}
    </div>
  )
}

function CampaignTargets({ campaignId }: { campaignId: string }) {
  const [status, setStatus] = useState<InviteStatus | undefined>()
  const [page, setPage] = useState(1)
  const { data, isLoading } = useCampaignTargets(campaignId, { status, page })
  return (
    <Section title="Получатели" bodyClassName="p-0">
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
            <TableHead>Контакт</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead className="min-w-64">Текст</TableHead>
            <TableHead>Аккаунт</TableHead>
            <TableHead>Когда</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={5} rows={5} />
          ) : !data?.items.length ? (
            <TableEmptyRow cols={5}>Получателей нет</TableEmptyRow>
          ) : (
            data.items.map((t) => (
              <TableRow key={t.entryId} className="align-top">
                <TableCell className="font-mono text-xs">{t.kind === 'username' ? `@${t.value}` : t.kind === 'phone' ? `+${t.value}` : t.value}</TableCell>
                <TableCell className="max-w-56">
                  <Pill className={INVITE_STATUS[t.status].className}>{INVITE_STATUS[t.status].label}</Pill>
                  {t.error && <p className="mt-1 text-xs text-pretty text-muted-foreground">{t.error}</p>}
                </TableCell>
                <TableCell className="max-w-md text-sm text-pretty whitespace-pre-line">{t.text ?? '—'}</TableCell>
                <TableCell className="text-sm">{t.accountName ?? '—'}</TableCell>
                <TableCell className="text-sm">
                  <RelativeTime iso={t.doneAt} />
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
