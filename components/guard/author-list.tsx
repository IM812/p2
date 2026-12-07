'use client'

import { useState } from 'react'
import { PlusIcon, ShieldBanIcon, ShieldCheckIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, SearchInput, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useAuthorEntries, useCategories } from '@/lib/api/hooks'
import type { AuthorEntryKind } from '@/lib/api/guard'
import { formatNumber } from '@/lib/format'

const COPY = {
  block: {
    empty: 'Чёрный список пуст',
    emptyHint: 'Добавьте перекупщиков и ботов — их сообщения перестанут превращаться в заявки.',
    add: 'Добавить в чёрный список',
    dialog: 'Заблокировать авторов',
    dialogHint: 'Сообщения этих авторов отсеиваются до фильтров и AI — без затрат на проверку.',
  },
  exempt: {
    empty: 'Список пуст',
    emptyHint: 'Авторы из этого списка не упираются в лимит заявок на автора — например, постоянные заказчики.',
    add: 'Добавить авторов',
    dialog: 'Снять лимит для авторов',
    dialogHint: 'Лимит «заявок от одного автора за сутки» на них не действует. Чёрный список важнее этого списка.',
  },
} as const

const GLOBAL = '__global'

function AddAuthorsDialog({ kind, open, onOpenChange }: { kind: AuthorEntryKind; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data: categories } = useCategories()
  const [text, setText] = useState('')
  const [scope, setScope] = useState<string>(GLOBAL)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const lines = text.split('\n').filter((l) => l.trim()).length
  const scopes = [{ value: GLOBAL, label: 'Все категории' }, ...(categories ?? []).map((c) => ({ value: c.id, label: c.name }))]

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!lines) {
      setError('Вставьте хотя бы одного автора')
      return
    }
    setPending(true)
    try {
      const r = await api.addAuthorEntries({ kind, text, categoryId: scope === GLOBAL ? null : scope, reason })
      await revalidate('author-entries')
      toast.success(`Добавлено: ${formatNumber(r.added)}`, {
        description: [r.duplicates ? `уже были в списке: ${formatNumber(r.duplicates)}` : '', r.invalid.length ? `не распознано: ${r.invalid.length}` : '']
          .filter(Boolean)
          .join(' · ') || undefined,
      })
      if (r.invalid.length) setError(`Не распознаны строки: ${r.invalid.slice(0, 5).join(', ')}${r.invalid.length > 5 ? '…' : ''}`)
      else {
        setText('')
        setReason('')
        onOpenChange(false)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{COPY[kind].dialog}</DialogTitle>
            <DialogDescription>{COPY[kind].dialogHint}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="authors-text">Авторы, по одному на строку</FieldLabel>
              <Textarea
                id="authors-text"
                rows={8}
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  setError(null)
                }}
                placeholder={'123456789\n@username\nhttps://t.me/username\n987654321;@dealer'}
                className="font-mono text-xs"
                aria-invalid={!!error || undefined}
              />
              {error ? (
                <FieldError>{error}</FieldError>
              ) : (
                <FieldDescription>
                  Telegram ID, @username или ссылка. Подходит выгрузка из старой системы: из строки берутся первый ID и первый username.
                  {lines > 0 && ` Строк: ${formatNumber(lines)}.`}
                </FieldDescription>
              )}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="authors-scope">Где действует</FieldLabel>
                <Select items={scopes} value={scope} onValueChange={(v) => v && setScope(String(v))}>
                  <SelectTrigger id="authors-scope" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {scopes.map((s) => (
                        <SelectItem key={s.value} value={s.value}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="authors-reason">Причина</FieldLabel>
                <Input id="authors-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={kind === 'block' ? 'Перекупщик' : 'Постоянный заказчик'} maxLength={300} />
              </Field>
            </div>
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner data-icon="inline-start" />}
              Добавить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AuthorList({ kind }: { kind: AuthorEntryKind }) {
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<string | undefined>()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const { data: categories } = useCategories()
  const query = { kind, search, categoryId: scope === GLOBAL ? ('global' as const) : scope, page, pageSize }
  const { data, error, isLoading, mutate } = useAuthorEntries(query)
  const scopes = [{ value: GLOBAL, label: 'Только «все категории»' }, ...(categories ?? []).map((c) => ({ value: c.id, label: c.name }))]
  const Icon = kind === 'block' ? ShieldBanIcon : ShieldCheckIcon

  async function remove(id: string) {
    setDeleting(id)
    try {
      await api.deleteAuthorEntry(id)
      await mutate()
      toast.success('Запись удалена')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setDeleting(null)
    }
  }

  if (error) return <ErrorState error={error} onRetry={() => mutate()} />

  const filtered = !!search || !!scope
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Toolbar>
        <SearchInput
          value={search}
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
          placeholder="ID, username или причина"
          className="w-64"
        />
        <FilterSelect
          label="Категория"
          value={scope}
          onChange={(v) => {
            setScope(v)
            setPage(1)
          }}
          options={scopes}
          allLabel="Любая область"
        />
        <span className="ml-auto text-xs text-muted-foreground tabular">{data ? `${formatNumber(data.total)} записей` : ''}</span>
        <Button size="sm" onClick={() => setAdding(true)}>
          <PlusIcon data-icon="inline-start" />
          {COPY[kind].add}
        </Button>
      </Toolbar>
      {data && data.total === 0 && !filtered ? (
        <div className="p-4">
          <EmptyState icon={Icon} title={COPY[kind].empty} description={COPY[kind].emptyHint} />
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Автор</TableHead>
                <TableHead>Где действует</TableHead>
                <TableHead>Причина</TableHead>
                {kind === 'block' && <TableHead className="text-right">Отсеяно</TableHead>}
                <TableHead>Добавлен</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">Действия</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data ? (
                <TableSkeletonRows cols={kind === 'block' ? 6 : 5} rows={6} />
              ) : !data?.items.length ? (
                <TableEmptyRow cols={kind === 'block' ? 6 : 5}>Ничего не найдено</TableEmptyRow>
              ) : (
                data.items.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="text-sm">{e.username ? `@${e.username}` : e.name || 'Без имени'}</span>
                        {e.telegramId && <Mono className="text-xs text-muted-foreground">id {e.telegramId}</Mono>}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">{e.categoryName ?? <span className="text-muted-foreground">Все категории</span>}</TableCell>
                    <TableCell className="max-w-64 truncate text-sm text-muted-foreground">{e.reason || '—'}</TableCell>
                    {kind === 'block' && (
                      <TableCell className="text-right tabular text-sm">
                        {e.hits ? (
                          <span title={e.lastHitAt ? `Последний раз: ${new Date(e.lastHitAt).toLocaleString('ru-RU')}` : undefined}>{formatNumber(e.hits)}</span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                    )}
                    <TableCell className="text-xs text-muted-foreground">
                      <RelativeTime iso={e.createdAt} />
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon-sm" aria-label="Удалить запись" onClick={() => remove(e.id)} disabled={deleting === e.id}>
                        {deleting === e.id ? <Spinner /> : <Trash2Icon />}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {data && data.total > 0 && (
            <TablePagination
              page={page}
              pageSize={pageSize}
              total={data.total}
              onPageChange={setPage}
              onPageSizeChange={(s) => {
                setPageSize(s)
                setPage(1)
              }}
              pageSizes={[50, 100, 200]}
            />
          )}
        </>
      )}
      <AddAuthorsDialog kind={kind} open={adding} onOpenChange={setAdding} />
    </div>
  )
}
