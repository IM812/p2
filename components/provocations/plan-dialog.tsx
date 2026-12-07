'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { FilterSelect, SearchInput } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useCatalog, useCategories, useChatTaxonomy } from '@/lib/api/hooks'
import type { ProvocationScenario } from '@/lib/api/engagement'
import { formatNumber } from '@/lib/format'

export function PlanDialog({ scenario, open, onOpenChange }: { scenario: ProvocationScenario; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [search, setSearch] = useState('')
  const [tagId, setTagId] = useState<string | undefined>()
  const [regionId, setRegionId] = useState<string | undefined>()
  const [categoryId, setCategoryId] = useState<string | undefined>(scenario.categoryId ?? undefined)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [spread, setSpread] = useState('24')
  const [pending, setPending] = useState(false)
  const { data: taxonomy } = useChatTaxonomy()
  const { data: categories } = useCategories()
  const { data: chats, isLoading } = useCatalog({ search, tagId, regionId, categoryId })
  const list = chats ?? []
  const allSelected = list.length > 0 && list.every((c) => selected.has(c.id))

  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  async function submit() {
    const hours = Number(spread)
    if (!Number.isInteger(hours) || hours < 0 || hours > 720) {
      toast.error('Распределить можно на 0–720 часов')
      return
    }
    setPending(true)
    try {
      const r = await api.planProvocations(scenario.id, { catalogChatIds: [...selected], spreadHours: hours })
      await revalidate('provocations', 'provocation-scenarios')
      toast.success(`Запланировано вопросов: ${r.created}`, {
        description: r.skipped.length ? `Пропущено ${r.skipped.length}: ${r.skipped.slice(0, 3).map((s) => `${s.title} — ${s.reason.toLowerCase()}`).join('; ')}` : undefined,
      })
      setSelected(new Set())
      onOpenChange(false)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Запустить «{scenario.name}»</DialogTitle>
          <DialogDescription>Выберите чаты каталога. В каждом — один вопрос и один ответ; чаты, где вопрос был недавно, пропускаются.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder="Название или ссылка" className="w-52" />
          <FilterSelect label="Тег" value={tagId} onChange={setTagId} options={(taxonomy?.tags ?? []).map((t) => ({ value: t.id, label: `${t.name} · ${t.chats}` }))} allLabel="Любой тег" />
          <FilterSelect
            label="Регион"
            value={regionId}
            onChange={setRegionId}
            options={(taxonomy?.regions ?? []).map((r) => ({ value: r.id, label: `${r.name} · ${r.chats}` }))}
            allLabel="Любой регион"
          />
          <FilterSelect label="Категория" value={categoryId} onChange={setCategoryId} options={(categories ?? []).map((c) => ({ value: c.id, label: c.name }))} allLabel="Любая категория" />
        </div>
        <div className="flex flex-col overflow-hidden rounded-md border">
          <label className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm">
            <Checkbox
              checked={allSelected}
              onCheckedChange={(on) =>
                setSelected((s) => {
                  const next = new Set(s)
                  for (const c of list) {
                    if (on) next.add(c.id)
                    else next.delete(c.id)
                  }
                  return next
                })
              }
              disabled={!list.length}
            />
            Все найденные · {formatNumber(list.length)}
            <span className="ml-auto text-xs text-muted-foreground">Выбрано: {formatNumber(selected.size)}</span>
          </label>
          <ul className="flex max-h-72 flex-col divide-y overflow-y-auto">
            {isLoading && !chats ? (
              <li className="p-3 text-sm text-muted-foreground">Загрузка…</li>
            ) : !list.length ? (
              <li className="p-3 text-sm text-muted-foreground">Под фильтр не попал ни один чат каталога</li>
            ) : (
              list.map((c) => (
                <li key={c.id}>
                  <label className="flex items-center gap-2 px-3 py-2 text-sm">
                    <Checkbox checked={selected.has(c.id)} onCheckedChange={(on) => toggle(c.id, !!on)} />
                    <span className="min-w-0 flex-1 truncate">{c.title ?? c.link}</span>
                    <span className="hidden shrink-0 truncate text-xs text-muted-foreground sm:block">
                      {[c.region?.name, ...c.tags.slice(0, 2).map((t) => t.name)].filter(Boolean).join(' · ')}
                    </span>
                  </label>
                </li>
              ))
            )}
          </ul>
        </div>
        <Field>
          <FieldLabel htmlFor="plan-spread">Распределить на, часов</FieldLabel>
          <Input id="plan-spread" type="number" min={0} max={720} value={spread} onChange={(e) => setSpread(e.target.value)} className="w-32" />
          <FieldDescription>Вопросы уйдут равномерно со случайным сдвигом, с учётом лимита в сутки и расписания категории.</FieldDescription>
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
            Отмена
          </Button>
          <Button onClick={submit} disabled={pending || selected.size === 0}>
            {pending && <Spinner data-icon="inline-start" />}
            Запланировать {selected.size ? formatNumber(selected.size) : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
