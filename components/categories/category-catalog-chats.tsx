'use client'

import { useEffect, useMemo, useState } from 'react'
import { CheckIcon, DownloadIcon, LibraryIcon, SearchIcon, SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { EmptyState } from '@/components/shared/data-states'
import { api, errorMessage, revalidate, useCatalog, useCategoryCatalog } from '@/lib/api/hooks'
import type { CategoryView, CatalogChatView } from '@/lib/api/service'

type Busy = 'save' | 'import' | 'suggest' | null

export function CategoryCatalogChats({ category }: { category: CategoryView }) {
  const { data: assigned, isLoading } = useCategoryCatalog(category.id)
  const { data: catalog } = useCatalog({})
  const [selected, setSelected] = useState<string[]>([])
  const [suggested, setSuggested] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<Busy>(null)

  useEffect(() => setSelected((assigned ?? []).map((c) => c.id)), [assigned])

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (catalog ?? []).filter((c) => !q || [c.title, c.username, c.link, c.note].some((v) => v?.toLowerCase().includes(q)))
  }, [catalog, search])

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const allVisibleSelected = rows.length > 0 && rows.every((c) => selectedSet.has(c.id))
  const someVisibleSelected = rows.some((c) => selectedSet.has(c.id))

  function toggle(id: string, checked: boolean) {
    setSelected((current) => (checked ? [...new Set([...current, id])] : current.filter((x) => x !== id)))
  }

  function toggleVisible(checked: boolean) {
    const visible = rows.map((c) => c.id)
    setSelected((current) => {
      if (checked) return [...new Set([...current, ...visible])]
      const drop = new Set(visible)
      return current.filter((x) => !drop.has(x))
    })
  }

  async function run(kind: Exclude<Busy, null>, action: () => Promise<void>) {
    setBusy(kind)
    try {
      await action()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const importAccountChats = () =>
    run('import', async () => {
      const r = await api.importChatsToCatalog()
      await revalidate('catalog')
      toast.success(r.added || r.linked ? `В каталог добавлено чатов: ${r.added || r.linked}` : 'Все чаты аккаунтов уже в каталоге')
    })

  const suggest = () =>
    run('suggest', async () => {
      const { ids } = await api.suggestCategoryChats(category.id)
      setSuggested(new Set(ids))
      setSelected((current) => [...new Set([...current, ...ids])])
      toast.success(ids.length ? `AI отметил подходящих чатов: ${ids.length}. Проверьте и сохраните.` : 'AI не нашёл подходящих чатов')
    })

  const save = () =>
    run('save', async () => {
      await api.updateCategoryCatalog(category.id, selected)
      await revalidate('category-catalog', 'catalog', 'chats', 'category')
      setSuggested(new Set())
      toast.success(`Для категории выбрано чатов: ${selected.length}`)
    })

  const catalogEmpty = !isLoading && (catalog ?? []).length === 0

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-48 flex-1 items-center gap-2">
            <SearchIcon className="size-4 text-muted-foreground" aria-hidden />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по каталогу"
              aria-label="Поиск по каталогу"
              className="border-0 shadow-none focus-visible:ring-0"
            />
          </div>
          <Button variant="outline" onClick={importAccountChats} disabled={busy !== null}>
            {busy === 'import' ? <Spinner /> : <DownloadIcon />}
            Импортировать чаты
          </Button>
          <Button variant="outline" onClick={suggest} disabled={busy !== null || catalogEmpty}>
            {busy === 'suggest' ? <Spinner /> : <SparklesIcon />}
            Подобрать AI
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={allVisibleSelected}
              indeterminate={someVisibleSelected && !allVisibleSelected}
              onCheckedChange={(value) => toggleVisible(value === true)}
              disabled={rows.length === 0}
            />
            {search.trim() ? `Выбрать найденные (${rows.length})` : `Выбрать все (${rows.length})`}
          </label>
          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">Выбрано: {selected.length}</span>
            <Button onClick={save} disabled={busy !== null || isLoading}>
              {busy === 'save' ? <Spinner /> : <CheckIcon />}
              Сохранить чаты категории
            </Button>
          </div>
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">
        {!isLoading && rows.length === 0 ? (
          search.trim() ? (
            <EmptyState icon={SearchIcon} title="Ничего не найдено" description="Попробуйте другой запрос." />
          ) : (
            <div className="flex flex-col items-center gap-4 pb-8">
              <EmptyState icon={LibraryIcon} title="Каталог чатов пуст" description="Импортируйте чаты, в которых уже состоят ваши аккаунты, или добавьте ссылки в разделе «Каталог чатов»." />
              <Button onClick={importAccountChats} disabled={busy !== null}>
                {busy === 'import' ? <Spinner /> : <DownloadIcon />}
                Импортировать чаты
              </Button>
            </div>
          )
        ) : (
          <div className="divide-y">
            {rows.map((chat) => (
              <CatalogChoice
                key={chat.id}
                chat={chat}
                checked={selectedSet.has(chat.id)}
                suggested={suggested.has(chat.id)}
                onChange={(value) => toggle(chat.id, value)}
              />
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Один чат можно выбрать в нескольких категориях. «Подобрать AI» только отмечает чаты по названию — проверьте выбор и нажмите «Сохранить».
      </p>
    </div>
  )
}

function CatalogChoice({
  chat,
  checked,
  suggested,
  onChange,
}: {
  chat: CatalogChatView
  checked: boolean
  suggested: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="flex cursor-pointer items-center gap-3 px-4 py-3 hover:bg-muted/40">
      <Checkbox checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{chat.title ?? chat.username ?? chat.link}</span>
        <span className="truncate text-xs text-muted-foreground">
          {chat.link.replace(/^https:\/\//, '')} · аккаунтов: {chat.assignments.length}
        </span>
      </span>
      {suggested && (
        <span className="flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          <SparklesIcon className="size-3" aria-hidden />
          AI
        </span>
      )}
    </label>
  )
}
