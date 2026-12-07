'use client'

import { useEffect, useMemo, useState } from 'react'
import { CalendarClockIcon, CopyIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { FilterSelect } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useAccounts, useCatalogLinkMatches, useJoinQueue } from '@/lib/api/hooks'
import type { CatalogLinkMatch, JoinQueueView } from '@/lib/api/service'
import { useCategoryOptions } from '@/lib/api/options'
import { ACCOUNT_CHAT_LIMIT, MAX_CATALOG_LINKS, categorySlug, planDistribution } from '@/lib/catalog-plan'
import { chatLinkKey, parseChatLink, splitLinks } from '@/lib/chat-link'
import { formatClock, formatDuration, formatNumber, formatShortDateTime, pluralize } from '@/lib/format'
import type { ID } from '@/lib/types'
import { AccountPicker } from './account-picker'

type Mode = 'distribute' | 'all'

function analyze(text: string) {
  const lines = splitLinks(text)
  /** key → the first way the link was written, in paste order. */
  const first = new Map<string, string>()
  const counts = new Map<string, number>()
  const invalid: string[] = []
  for (const line of lines) {
    try {
      const key = chatLinkKey(parseChatLink(line))
      if (!first.has(key)) first.set(key, line)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    } catch {
      invalid.push(line)
    }
  }
  const repeats = [...counts].filter(([, n]) => n > 1).map(([key, n]) => ({ key, link: first.get(key)!, count: n }))
  const duplicates = repeats.reduce((s, r) => s + r.count - 1, 0)
  return { lines, first, valid: first.size, duplicates, repeats, invalid }
}

/** Rebuilds the pasted list: one line per chat, optionally without chats the system already has. Unparsed lines stay so they remain visible. */
function dedupe(parsed: ReturnType<typeof analyze>, drop: Set<string>) {
  const kept = [...parsed.first].filter(([key]) => !drop.has(key)).map(([, link]) => link)
  return [...kept, ...parsed.invalid].join('\n')
}

function useDebounced<T>(value: T, ms: number) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return debounced
}

function matchLabel(m: CatalogLinkMatch) {
  if (m.source === 'accounts') return `аккаунты уже в чате: ${m.joinedAccounts}`
  const parts = ['в каталоге', m.categoryName ? `«${m.categoryName}»` : 'без категории']
  if (m.joinedAccounts) parts.push(`вступили ${m.joinedAccounts} акк.`)
  return parts.join(' · ')
}

function Duplicates({
  parsed,
  matches,
  onChange,
}: {
  parsed: ReturnType<typeof analyze>
  matches: CatalogLinkMatch[]
  onChange: (text: string) => void
}) {
  const known = matches.filter((m) => parsed.first.has(m.key))
  if (parsed.duplicates === 0 && known.length === 0) return null
  const total = parsed.duplicates + known.length

  return (
    <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning-soft px-3 py-2.5 text-sm" role="status">
      <div className="flex items-start gap-3">
        <CopyIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">Найдены дубли: {formatNumber(total)}</p>
          <ul className="flex flex-col gap-0.5 text-muted-foreground">
            {parsed.duplicates > 0 && (
              <li>
                Повторяются в списке: {formatNumber(parsed.duplicates)} (
                {parsed.repeats
                  .slice(0, 3)
                  .map((r) => `${r.link} ×${r.count}`)
                  .join(', ')}
                {parsed.repeats.length > 3 && ` и ещё ${parsed.repeats.length - 3}`})
              </li>
            )}
            {known.length > 0 && <li>Уже есть в системе: {formatNumber(known.length)}. Если оставить, у них обновятся категория и заметка.</li>}
          </ul>
        </div>
      </div>
      {known.length > 0 && (
        <ul className="flex max-h-36 flex-col gap-1 overflow-y-auto border-t border-warning/30 pt-2">
          {known.map((m) => (
            <li key={m.key} className="flex items-baseline justify-between gap-3 text-xs">
              <span className="min-w-0 truncate">
                <span className="font-mono">{parsed.first.get(m.key)}</span>
                {m.title && <span className="text-muted-foreground"> — {m.title}</span>}
              </span>
              <span className="shrink-0 text-muted-foreground">{matchLabel(m)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => onChange(dedupe(parsed, new Set(known.map((m) => m.key))))}>
          <Trash2Icon data-icon="inline-start" />
          Удалить все дубли ({formatNumber(total)})
        </Button>
        {parsed.duplicates > 0 && known.length > 0 && (
          <Button type="button" size="sm" variant="outline" onClick={() => onChange(dedupe(parsed, new Set()))}>
            Только повторы ({formatNumber(parsed.duplicates)})
          </Button>
        )}
      </div>
    </div>
  )
}

const chatsWord = (n: number) => pluralize(n, ['чат', 'чата', 'чатов'])

function finishLabel(queue: JoinQueueView, perAccount: Map<ID, number>) {
  const interval = queue.joinIntervalSeconds * 1000
  const now = Date.now()
  let finish = now
  for (const [id, n] of perAccount) {
    if (n === 0) continue
    const a = queue.accounts.find((x) => x.accountId === id)
    // New chats go to the end of each account's existing queue; the slowest account sets the finish time.
    const start = a?.finishAt ? new Date(a.finishAt).getTime() + interval : now
    finish = Math.max(finish, start + (n - 1) * interval)
  }
  const iso = new Date(finish).toISOString()
  const sameDay = new Date(finish).toDateString() === new Date(now).toDateString()
  return { when: sameDay ? `в ${formatClock(iso)}` : formatShortDateTime(iso), wait: formatDuration((finish - now) / 1000) }
}

function Plan({ mode, accountIds, chats }: { mode: Mode; accountIds: ID[]; chats: number }) {
  const { data: queue } = useJoinQueue()
  const { data: accounts } = useAccounts()
  if (!queue || chats === 0 || accountIds.length === 0) return null

  const nameOf = (id: ID) => accounts?.find((a) => a.id === id)?.displayName ?? 'Аккаунт'
  const seats = accountIds.map((accountId) => ({ accountId, free: queue.accounts.find((a) => a.accountId === accountId)?.freeSeats ?? 0 }))

  if (mode === 'all') {
    const full = seats.filter((s) => s.free < chats)
    const { when, wait } = finishLabel(queue, new Map(accountIds.map((id) => [id, chats])))
    return (
      <div className="flex flex-col gap-2 rounded-md border bg-muted/40 px-3 py-2.5 text-sm">
        <p className="flex gap-3 text-pretty text-muted-foreground">
          <CalendarClockIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            Каждый аккаунт вступит в {chatsWord(chats)} по одному раз в {formatDuration(queue.joinIntervalSeconds)}.{' '}
            <span className="text-foreground">Готово примерно {when}</span> (через {wait}).
          </span>
        </p>
        {full.length > 0 && (
          <p className="flex gap-3 text-pretty text-destructive">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            <span>
              Не хватит мест у {pluralize(full.length, ['аккаунта', 'аккаунтов', 'аккаунтов'])}: Telegram разрешает не больше {ACCOUNT_CHAT_LIMIT} чатов на аккаунт.
              Выберите «Распределить».
            </span>
          </p>
        )}
      </div>
    )
  }

  const plan = planDistribution(chats, seats)
  const totalFree = seats.reduce((s, x) => s + Math.max(0, x.free), 0)
  const accountsNeeded = Math.ceil(plan.unassigned / ACCOUNT_CHAT_LIMIT)
  const { when, wait } = finishLabel(queue, plan.counts)
  const rows = [...plan.counts].filter(([, n]) => n > 0)

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/40 px-3 py-2.5 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">План распределения</span>
        <span className="text-xs text-muted-foreground tabular">
          мест свободно: {formatNumber(totalFree)} из {formatNumber(seats.length * ACCOUNT_CHAT_LIMIT)}
        </span>
      </div>
      {rows.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {rows.map(([id, n]) => (
            <li key={id} className="flex items-center justify-between gap-3 text-muted-foreground">
              <span className="truncate">{nameOf(id)}</span>
              <span className="shrink-0 text-foreground tabular">+{formatNumber(n)}</span>
            </li>
          ))}
        </ul>
      )}
      {plan.unassigned > 0 ? (
        <p className="flex gap-3 text-pretty text-destructive">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            Не хватает мест для {chatsWord(plan.unassigned)}: нужно ещё примерно{' '}
            {pluralize(accountsNeeded, ['аккаунт', 'аккаунта', 'аккаунтов'])} по {ACCOUNT_CHAT_LIMIT}. Эти чаты останутся в каталоге без аккаунта —
            их можно раздать позже, загрузив тот же список с новыми аккаунтами.
          </span>
        </p>
      ) : null}
      {plan.order.length > 0 && (
        <p className="flex gap-3 text-pretty text-muted-foreground">
          <CalendarClockIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            Аккаунты вступают параллельно, каждый по одному чату раз в {formatDuration(queue.joinIntervalSeconds)}.{' '}
            <span className="text-foreground">Готово примерно {when}</span> (через {wait}).
          </span>
        </p>
      )}
    </div>
  )
}

function NewCategory({ onCreated, onCancel }: { onCreated: (id: ID) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)

  async function create() {
    const value = name.trim()
    if (!value) return
    setPending(true)
    try {
      const created = await api.createCategory({ name: value, slug: categorySlug(value), description: '' }).catch((err) => {
        // The transliterated slug may already be taken by a similarly named category.
        if (errorMessage(err).includes('идентификатор')) {
          return api.createCategory({ name: value, slug: `${categorySlug(value)}-${Date.now().toString(36).slice(-4)}`, description: '' })
        }
        throw err
      })
      await revalidate('categories', 'category')
      toast.success(`Категория «${created.name}» создана`)
      onCreated(created.id)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex gap-2">
      <Input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          create()
        }}
        placeholder="Название, например: Аренда Бали"
        aria-label="Название новой категории"
        maxLength={100}
      />
      <Button type="button" disabled={pending || !name.trim()} onClick={create}>
        {pending && <Spinner data-icon="inline-start" />}
        Создать
      </Button>
      <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
        Отмена
      </Button>
    </div>
  )
}

export function AddCatalogDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const categories = useCategoryOptions()
  const { data: accounts } = useAccounts()
  const [links, setLinks] = useState('')
  const [accountIds, setAccountIds] = useState<ID[]>([])
  const [accountsTouched, setAccountsTouched] = useState(false)
  const [categoryId, setCategoryId] = useState<ID | undefined>()
  const [creatingCategory, setCreatingCategory] = useState(false)
  const [mode, setMode] = useState<Mode>('distribute')
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [serverInvalid, setServerInvalid] = useState<{ link: string; error: string }[]>([])

  const parsed = useMemo(() => analyze(links), [links])
  const tooMany = parsed.lines.length > MAX_CATALOG_LINKS
  const uniqueLinks = useMemo(() => (tooMany ? [] : [...parsed.first.values()]), [parsed, tooMany])
  const { data: matches } = useCatalogLinkMatches(useDebounced(uniqueLinks, 400))
  const categoryName = categories.find((c) => c.value === categoryId)?.label
  const matchingAccounts = (accounts ?? []).filter((a) => categoryId && a.workCategoryId === categoryId)

  function pickCategory(id: ID | undefined) {
    setCategoryId(id)
    // Accounts that work in this category are the natural choice — until the admin picks accounts by hand.
    if (!accountsTouched) setAccountIds((accounts ?? []).filter((a) => id && a.workCategoryId === id).map((a) => a.id))
  }

  function reset() {
    setLinks('')
    setNote('')
    setAccountIds([])
    setAccountsTouched(false)
    setCategoryId(undefined)
    setCreatingCategory(false)
    setMode('distribute')
    setServerInvalid([])
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    try {
      const r = await api.addCatalogChats({ links: parsed.lines, accountIds, categoryId: categoryId ?? null, note, mode })
      setServerInvalid(r.invalid)
      await revalidate('catalog')
      const details = [
        r.assigned ? (mode === 'distribute' ? `распределено ${formatNumber(r.assigned)}` : `вступлений в очереди ${formatNumber(r.assigned)}`) : null,
        r.alreadyAssigned ? `уже с аккаунтом ${formatNumber(r.alreadyAssigned)}` : null,
        r.unassigned ? `без аккаунта ${formatNumber(r.unassigned)} — не хватило мест` : null,
      ].filter(Boolean)
      const title = `Добавлено ${formatNumber(r.added)}, обновлено ${formatNumber(r.updated)}${r.invalid.length ? `, с ошибкой ${r.invalid.length}` : ''}`
      const notify = r.unassigned ? toast.warning : toast.success
      notify(title, { description: details.length ? `${details.join(' · ')}. Прогресс — во вкладке «Очередь вступлений».` : undefined })
      if (r.invalid.length === 0) {
        onOpenChange(false)
        setTimeout(reset, 200)
      } else {
        setLinks(r.invalid.map((i) => i.link).join('\n'))
      }
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  const submitLabel =
    accountIds.length && parsed.valid
      ? mode === 'distribute'
        ? `Распределить · ${chatsWord(parsed.valid)}`
        : `Поставить в очередь · ${chatsWord(parsed.valid)}`
      : 'Добавить в каталог'

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>Загрузить чаты</DialogTitle>
            <DialogDescription>
              Вставьте список ссылок — например, столбец из таблицы. Аккаунты вступят в них по очереди с безопасной паузой.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={serverInvalid.length > 0 || tooMany || undefined}>
              <FieldLabel htmlFor="catalog-links">Ссылки на чаты</FieldLabel>
              <Textarea
                id="catalog-links"
                rows={7}
                value={links}
                onChange={(e) => {
                  setLinks(e.target.value)
                  setServerInvalid([])
                }}
                placeholder={'@realty_chat\nhttps://t.me/+AbCdEf123\nt.me/moscow_rent'}
                className="max-h-64 font-mono text-sm"
                required
              />
              {parsed.lines.length > 0 ? (
                <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular" aria-live="polite">
                  <span className="text-foreground">Чатов: {formatNumber(parsed.valid)}</span>
                  {parsed.invalid.length > 0 && <span className="text-destructive">не распознано: {parsed.invalid.length}</span>}
                </p>
              ) : (
                <FieldDescription>Подходят @username, t.me/username и приглашения t.me/+… — по одной в строке, через пробел или запятую.</FieldDescription>
              )}
              {!tooMany && (
                <Duplicates
                  parsed={parsed}
                  matches={matches ?? []}
                  onChange={(text) => {
                    setLinks(text)
                    setServerInvalid([])
                  }}
                />
              )}
              {tooMany && <FieldError>Не более {formatNumber(MAX_CATALOG_LINKS)} ссылок за раз — разбейте список на части.</FieldError>}
              {parsed.invalid.length > 0 && serverInvalid.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Будут пропущены: <span className="font-mono text-destructive">{parsed.invalid.slice(0, 4).join(', ')}</span>
                  {parsed.invalid.length > 4 && ` и ещё ${parsed.invalid.length - 4}`}
                </p>
              )}
              {serverInvalid.length > 0 && (
                <FieldError>
                  <ul className="flex max-h-32 flex-col gap-0.5 overflow-y-auto">
                    {serverInvalid.map((i) => (
                      <li key={i.link}>
                        <span className="font-mono">{i.link}</span> — {i.error}
                      </li>
                    ))}
                  </ul>
                </FieldError>
              )}
            </Field>
            <Field>
              <FieldLabel>Категория чатов</FieldLabel>
              {creatingCategory ? (
                <NewCategory
                  onCancel={() => setCreatingCategory(false)}
                  onCreated={(id) => {
                    setCreatingCategory(false)
                    pickCategory(id)
                  }}
                />
              ) : (
                <div className="flex gap-2">
                  <FilterSelect label="Категория" value={categoryId} onChange={pickCategory} options={categories} allLabel="Без категории" className="min-w-0 flex-1" />
                  <Button type="button" variant="outline" onClick={() => setCreatingCategory(true)}>
                    <PlusIcon data-icon="inline-start" />
                    Новая
                  </Button>
                </div>
              )}
              <FieldDescription>
                {categoryId && matchingAccounts.length > 0 && !accountsTouched
                  ? `Выбраны аккаунты, которые работают в «${categoryName}».`
                  : 'После вступления чат сразу получит категорию и начнёт отслеживаться.'}
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel>Какие аккаунты вступают</FieldLabel>
              <ToggleGroup
                value={[mode]}
                onValueChange={(v) => v[0] && setMode(v[0] as Mode)}
                variant="outline"
                size="sm"
                spacing={0}
                aria-label="Как распределить чаты"
              >
                <ToggleGroupItem value="distribute" className="px-3">
                  Распределить между аккаунтами
                </ToggleGroupItem>
                <ToggleGroupItem value="all" className="px-3">
                  Каждый во все чаты
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {mode === 'distribute'
                  ? `Каждый чат достанется одному аккаунту — не больше ${ACCOUNT_CHAT_LIMIT} чатов на аккаунт, как разрешает Telegram.`
                  : 'Все выбранные аккаунты вступят в каждый чат — подходит для небольших списков.'}
              </FieldDescription>
              <AccountPicker
                value={accountIds}
                onChange={(ids) => {
                  setAccountsTouched(true)
                  setAccountIds(ids)
                }}
              />
              {accountIds.length === 0 && <FieldDescription>Можно оставить пустым и назначить аккаунты позже.</FieldDescription>}
            </Field>
            <Plan mode={mode} accountIds={accountIds} chats={parsed.valid} />
            <Field>
              <FieldLabel htmlFor="catalog-note">
                Заметка <span className="font-normal text-muted-foreground">(необязательно)</span>
              </FieldLabel>
              <Input id="catalog-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Например: аренда, Москва" maxLength={500} />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending || parsed.valid === 0 || tooMany}>
              {pending && <Spinner data-icon="inline-start" />}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
