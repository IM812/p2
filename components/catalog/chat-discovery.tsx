'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CheckIcon, KeyRoundIcon, SearchIcon, SparklesIcon, TelescopeIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AccountPicker } from '@/components/catalog/account-picker'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { ChatsSubnav } from '@/components/chats/chats-subnav'
import { PlainSelect } from '@/components/shared/plain-select'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useCategories, useChatSearch, useDiscoveryStatus, useRules } from '@/lib/api/hooks'
import type { FoundChat } from '@/lib/api/insights'
import { formatNumber } from '@/lib/format'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'

type Source = 'telegram' | 'tgstat'
const NONE = '__none'

function TgstatTokenForm({ onSaved }: { onSaved: () => void }) {
  const [token, setToken] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await api.setDiscoveryToken(token)
      toast.success('Токен TGStat сохранён')
      setToken('')
      onSaved()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-dashed p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (token.trim()) save()
      }}
    >
      <Field>
        <FieldLabel htmlFor="tgstat-token">Токен TGStat API</FieldLabel>
        <div className="flex gap-2">
          <Input id="tgstat-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Вставьте токен" />
          <Button type="submit" disabled={!token.trim() || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </div>
        <FieldDescription>
          Нужен тариф TGStat API с методом поиска каналов. Токен хранится зашифрованным, проверяется пробным запросом.
        </FieldDescription>
      </Field>
    </form>
  )
}

function AddToCatalogDialog({
  chats,
  categoryId,
  onClose,
  onDone,
}: {
  chats: FoundChat[]
  categoryId: ID | null
  onClose: () => void
  onDone: () => void
}) {
  const [accountIds, setAccountIds] = useState<ID[]>([])
  const [saving, setSaving] = useState(false)
  async function submit() {
    setSaving(true)
    try {
      const r = await api.addCatalogChats({
        links: chats.map((c) => c.link!).filter(Boolean),
        accountIds,
        categoryId,
        note: 'Найдено поиском',
        mode: 'distribute',
      })
      await revalidate('catalog', 'chat-search', 'discovery')
      toast.success(`В каталоге: +${r.added} новых, ${r.updated} обновлено${r.assigned ? `, на вступление поставлено ${r.assigned}` : ''}`)
      if (r.invalid.length) toast.warning(`Не добавлено ${r.invalid.length}: ${r.invalid[0].error}`)
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Добавить {chats.length} чат(ов) в каталог</DialogTitle>
          <DialogDescription>
            Чаты распределятся между выбранными аккаунтами в пределах свободных мест; вступление идёт по очереди с обычным темпом каталога.
          </DialogDescription>
        </DialogHeader>
        <AccountPicker value={accountIds} onChange={setAccountIds} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving && <Spinner data-icon="inline-start" />}
            {accountIds.length ? 'Добавить и вступить' : 'Добавить без вступления'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Results({ searchId, categoryId }: { searchId: ID; categoryId: ID | null }) {
  const { data: search, error, mutate } = useChatSearch(searchId)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [kind, setKind] = useState<'group' | 'all'>('group')
  const [adding, setAdding] = useState<FoundChat[] | null>(null)

  const rows = useMemo(() => (search?.results ?? []).filter((c) => kind === 'all' || c.kind === 'group'), [search, kind])
  const addable = rows.filter((c) => c.link && !c.inCatalog)
  const picked = addable.filter((c) => selected.has(c.link!))

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!search || search.status === 'pending') {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground" role="status">
        <Spinner />
        {search?.source === 'tgstat' ? 'Запрос к TGStat…' : 'Аккаунт ищет в Telegram…'}
      </div>
    )
  }
  if (search.status === 'failed') return <ErrorState error={new Error(search.error ?? 'Поиск не выполнился')} title="Поиск не выполнился" />

  const toggle = (link: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(link)
      else next.delete(link)
      return next
    })

  return (
    <Section
      title={`Найдено: ${search.results.length}`}
      description={`«${search.query}» · ${search.source === 'tgstat' ? 'TGStat' : 'поиск Telegram'}`}
      actions={
        <div className="flex items-center gap-2">
          <ToggleGroup size="sm" variant="outline" spacing={0} value={[kind]} onValueChange={(v) => v[0] && setKind(v[0] as 'group' | 'all')} aria-label="Тип">
            <ToggleGroupItem value="group" className="px-2.5 text-xs">
              Только группы
            </ToggleGroupItem>
            <ToggleGroupItem value="all" className="px-2.5 text-xs">
              И каналы
            </ToggleGroupItem>
          </ToggleGroup>
          <Button size="sm" disabled={!picked.length} onClick={() => setAdding(picked)}>
            Добавить в каталог{picked.length ? ` (${picked.length})` : ''}
          </Button>
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState icon={SearchIcon} title="Ничего не найдено" description="Попробуйте другие слова или несколько запросов через запятую." />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="Выбрать все"
                    checked={addable.length > 0 && picked.length === addable.length}
                    onCheckedChange={(on) => setSelected(new Set(on === true ? addable.map((c) => c.link!) : []))}
                  />
                </TableHead>
                <TableHead>Чат</TableHead>
                <TableHead className="text-right">Участников</TableHead>
                <TableHead className="w-32">
                  <span className="sr-only">Статус</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((c) => {
                const key = c.link ?? c.title
                return (
                  <TableRow key={key} className={cn(c.inCatalog && 'opacity-60')}>
                    <TableCell>
                      <Checkbox
                        aria-label={`Выбрать ${c.title}`}
                        disabled={!c.link || c.inCatalog}
                        checked={Boolean(c.link && selected.has(c.link))}
                        onCheckedChange={(on) => c.link && toggle(c.link, on === true)}
                      />
                    </TableCell>
                    <TableCell className="max-w-96">
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{c.title}</span>
                        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                          {c.link ? (
                            <a href={c.link} target="_blank" rel="noreferrer" className="truncate hover:underline underline-offset-2">
                              @{c.username}
                            </a>
                          ) : (
                            <span>без публичной ссылки</span>
                          )}
                          {c.kind === 'channel' && <span>· канал</span>}
                        </div>
                        {c.about && <span className="line-clamp-2 text-xs text-muted-foreground">{c.about}</span>}
                      </div>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{c.members === null ? '—' : formatNumber(c.members)}</TableCell>
                    <TableCell className="text-right">
                      {c.inCatalog && (
                        <Badge variant="secondary" className="gap-1">
                          <CheckIcon aria-hidden className="size-3" />
                          Уже в каталоге
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {adding && (
        <AddToCatalogDialog
          chats={adding}
          categoryId={categoryId}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null)
            setSelected(new Set())
          }}
        />
      )}
    </Section>
  )
}

function KeywordSuggestions({ categoryId, onPick }: { categoryId: ID; onPick: (q: string) => void }) {
  const { data: rules } = useRules({ categoryId })
  const words = (rules ?? [])
    .filter((r) => r.type === 'include_any' && r.active)
    .flatMap((r) => r.values)
    .filter((v) => v.length >= 4 && v.length <= 40)
    .slice(0, 8)
  if (!words.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">Из ключей категории:</span>
      {words.map((w) => (
        <button
          key={w}
          type="button"
          onClick={() => onPick(w)}
          className="rounded-md border px-2 py-0.5 text-xs transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          {w}
        </button>
      ))}
      <button
        type="button"
        onClick={() => onPick(words.slice(0, 5).join(', '))}
        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-primary hover:underline underline-offset-2"
      >
        <SparklesIcon aria-hidden className="size-3" />
        все сразу
      </button>
    </div>
  )
}

export function ChatDiscovery() {
  const { data: status, mutate } = useDiscoveryStatus()
  const { data: categories } = useCategories()
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<Source>('telegram')
  const [accountId, setAccountId] = useState<string>(NONE)
  const [categoryId, setCategoryId] = useState<string>(NONE)
  const [searchId, setSearchId] = useState<ID | null>(null)
  const [starting, setStarting] = useState(false)

  const category = categoryId === NONE ? null : categoryId
  const needsToken = source === 'tgstat' && status && !status.tgstatConfigured
  const noSearchAccount = source === 'telegram' && status && status.searchAccounts.length === 0

  async function start() {
    if (query.trim().length < 2) return
    setStarting(true)
    try {
      const s = await api.startChatSearch({ query, source, accountId: accountId === NONE ? undefined : accountId })
      setSearchId(s.id)
      await revalidate('discovery')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <ChatsSubnav />
      <PageHeader
        title="Поиск новых чатов"
        description="Ищет публичные группы по теме через глобальный поиск Telegram (от имени одного из аккаунтов) или TGStat — и добавляет выбранные в каталог одной кнопкой."
      />
      <PageBody>
        <Section bodyClassName="flex flex-col gap-4 p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
            <Field className="lg:w-56">
              <FieldLabel htmlFor="discovery-category">Для категории</FieldLabel>
              <PlainSelect
                id="discovery-category"
                className="w-full"
                value={categoryId}
                onChange={setCategoryId}
                items={[{ value: NONE, label: 'Без категории' }, ...(categories ?? []).map((c) => ({ value: c.id, label: c.name }))]}
              />
            </Field>
            <Field className="flex-1">
              <FieldLabel htmlFor="discovery-query">Запрос</FieldLabel>
              <Input
                id="discovery-query"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) start()
                }}
                placeholder="Например: ремонт квартир, дизайн интерьера"
                maxLength={200}
              />
            </Field>
            <ToggleGroup variant="outline" spacing={0} value={[source]} onValueChange={(v) => v[0] && setSource(v[0] as Source)} aria-label="Источник">
              <ToggleGroupItem value="telegram" className="px-3">
                Telegram
              </ToggleGroupItem>
              <ToggleGroupItem value="tgstat" className="px-3">
                TGStat
              </ToggleGroupItem>
            </ToggleGroup>
            {source === 'telegram' && (
              <PlainSelect
                className="lg:w-48"
                ariaLabel="Аккаунт для поиска"
                value={accountId}
                onChange={setAccountId}
                items={[{ value: NONE, label: 'Любой активный аккаунт' }, ...(status?.searchAccounts ?? []).map((a) => ({ value: a.id, label: a.name }))]}
              />
            )}
            <Button onClick={start} disabled={starting || query.trim().length < 2 || Boolean(needsToken) || Boolean(noSearchAccount)}>
              {starting ? <Spinner data-icon="inline-start" /> : <TelescopeIcon data-icon="inline-start" />}
              Найти
            </Button>
          </div>
          {category && <KeywordSuggestions categoryId={category} onPick={setQuery} />}
          {noSearchAccount && (
            <p role="status" className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-pretty">
              Для поиска через Telegram нужен хотя бы один авторизованный активный аккаунт.{' '}
              <Link href="/accounts" className="font-medium underline underline-offset-4">
                Открыть аккаунты
              </Link>{' '}
              или переключитесь на TGStat.
            </p>
          )}
          <p className="text-xs text-muted-foreground text-pretty">
            {source === 'telegram'
              ? 'Telegram отдаёт до 100 результатов на запрос; несколько запросов через запятую объединяются (до 5). Поиск не вступает в чаты.'
              : 'TGStat находит больше групп, включая небольшие, и показывает описание. Нужен платный тариф с поиском каналов — на бесплатном Stat API (FREE) поиск недоступен.'}
          </p>
          {needsToken && (
            <TgstatTokenForm
              onSaved={() => {
                mutate()
              }}
            />
          )}
          {source === 'tgstat' && status?.tgstatConfigured && (
            <button
              type="button"
              className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={async () => {
                await api.setDiscoveryToken(null)
                await mutate()
                toast.success('Токен TGStat удалён')
              }}
            >
              <KeyRoundIcon aria-hidden className="size-3" />
              Токен TGStat сохранён · удалить
            </button>
          )}
        </Section>

        {searchId ? (
          <Results key={searchId} searchId={searchId} categoryId={category} />
        ) : status?.recent.length ? (
          <Section title="Недавние поиски">
            <ul className="flex flex-col divide-y">
              {status.recent.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => setSearchId(s.id)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-muted/50"
                  >
                    <span className="truncate">{s.query}</span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      {s.source === 'tgstat' ? 'TGStat' : 'Telegram'} · {s.status === 'done' ? `${s.results.length} найдено` : s.status === 'failed' ? 'ошибка' : 'идёт…'} ·{' '}
                      <RelativeTime iso={s.createdAt} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </PageBody>
    </>
  )
}
