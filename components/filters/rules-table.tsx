'use client'

import { useMemo, useState } from 'react'
import { EllipsisIcon, FilterIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { FilterSelect, SearchInput, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useCategories, useRules } from '@/lib/api/hooks'
import { formatDateTime } from '@/lib/format'
import { matchModeLabel, ruleTypeMeta } from '@/lib/labels'
import type { FilterRule, FilterRuleType, ID } from '@/lib/types'
import { cn } from '@/lib/utils'
import { RuleDialog } from './rule-dialog'

const typeTone: Record<FilterRuleType, string> = {
  include_any: 'bg-info-soft text-info border-info/20',
  include_all: 'bg-accent text-accent-foreground border-primary/20',
  exclude_any: 'bg-danger-soft text-destructive border-destructive/20',
}

export function RuleTypeTag({ type }: { type: FilterRuleType }) {
  return <span className={cn('inline-flex h-5 items-center rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap', typeTone[type])}>{ruleTypeMeta[type].label}</span>
}

export function RulesTable({ fixedCategoryId, initialCategoryId }: { fixedCategoryId?: ID; initialCategoryId?: ID }) {
  const [categoryId, setCategoryId] = useState<ID | undefined>(initialCategoryId)
  const [search, setSearch] = useState('')
  const [type, setType] = useState<FilterRuleType | undefined>()
  const [editing, setEditing] = useState<FilterRule | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<FilterRule | null>(null)
  const [toggling, setToggling] = useState<ID | null>(null)

  const effectiveCategory = fixedCategoryId ?? categoryId
  const { data, error, isLoading, mutate } = useRules({ categoryId: effectiveCategory, search: search || undefined })
  const { data: categories } = useCategories()
  const catName = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c.name])), [categories])
  const items = useMemo(() => (data ?? []).filter((r) => !type || r.type === type), [data, type])

  async function toggle(rule: FilterRule, active: boolean) {
    setToggling(rule.id)
    try {
      await api.updateRule(rule.id, { active })
      await revalidate('rules', 'category-changes')
      toast.success(active ? `Правило «${rule.name}» включено` : `Правило «${rule.name}» выключено`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setToggling(null)
    }
  }

  const cols = fixedCategoryId ? 7 : 8
  const filtered = Boolean(search || type || (!fixedCategoryId && categoryId))

  return (
    <div className="flex min-w-0 flex-col">
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Название или значение" />
        {!fixedCategoryId && (
          <FilterSelect label="Категория" allLabel="Все категории" value={categoryId} onChange={setCategoryId} options={(categories ?? []).map((c) => ({ value: c.id, label: c.name }))} />
        )}
        <FilterSelect
          label="Тип условия"
          allLabel="Все типы"
          value={type}
          onChange={(v) => setType(v as FilterRuleType | undefined)}
          options={(Object.keys(ruleTypeMeta) as FilterRuleType[]).map((t) => ({ value: t, label: ruleTypeMeta[t].label }))}
        />
        <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" />
          Новое правило
        </Button>
      </Toolbar>
      {error && <div className="p-3"><ErrorState error={error} onRetry={() => mutate()} /></div>}
      <Table className="text-[13px]">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-14 pl-3"><span className="sr-only">Активно</span></TableHead>
            <TableHead>Правило</TableHead>
            {!fixedCategoryId && <TableHead className="hidden md:table-cell">Категория</TableHead>}
            <TableHead>Тип</TableHead>
            <TableHead className="hidden lg:table-cell">Значения</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Приоритет</TableHead>
            <TableHead className="hidden xl:table-cell">Создано</TableHead>
            <TableHead className="w-10 pr-3"><span className="sr-only">Действия</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data && <TableSkeletonRows cols={cols} rows={6} />}
          {data && items.length === 0 && (
            <TableEmptyRow cols={cols}>
              <EmptyState
                icon={FilterIcon}
                title={filtered ? 'Правила не найдены' : 'Правил пока нет'}
                description={filtered ? 'Измените условия поиска.' : 'Без правил сообщения не проходят фильтрацию. Добавьте ключевые слова и стоп-слова.'}
                action={<Button size="sm" onClick={() => setCreating(true)}><PlusIcon data-icon="inline-start" />Создать правило</Button>}
              />
            </TableEmptyRow>
          )}
          {items.map((r) => (
            <TableRow key={r.id} className={cn(!r.active && 'text-muted-foreground')}>
              <TableCell className="pl-3">
                <Switch size="sm" checked={r.active} disabled={toggling === r.id} onCheckedChange={(v) => toggle(r, v)} aria-label={`${r.active ? 'Выключить' : 'Включить'} правило «${r.name}»`} />
              </TableCell>
              <TableCell className="max-w-64">
                <button type="button" onClick={() => setEditing(r)} className="flex max-w-full flex-col text-left outline-none hover:underline focus-visible:underline">
                  <span className="truncate font-medium">{r.name}</span>
                  <span className="text-xs text-muted-foreground">{matchModeLabel[r.matchMode]}{r.chatId ? ' · только один чат' : ''}</span>
                </button>
              </TableCell>
              {!fixedCategoryId && <TableCell className="hidden max-w-40 truncate md:table-cell">{catName.get(r.categoryId) ?? '—'}</TableCell>}
              <TableCell><RuleTypeTag type={r.type} /></TableCell>
              <TableCell className="hidden max-w-80 lg:table-cell">
                <span className="line-clamp-1 font-mono text-xs" title={r.values.join(', ')}>
                  {r.values.slice(0, 6).join(', ')}
                  {r.values.length > 6 && <span className="text-muted-foreground"> +{r.values.length - 6}</span>}
                </span>
              </TableCell>
              <TableCell className="hidden text-right tabular sm:table-cell">{r.priority}</TableCell>
              <TableCell className="hidden whitespace-nowrap text-muted-foreground xl:table-cell">{formatDateTime(r.createdAt)}</TableCell>
              <TableCell className="pr-3">
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Действия с правилом «${r.name}»`} />}>
                    <EllipsisIcon />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      <DropdownMenuItem onClick={() => setEditing(r)}><PencilIcon />Редактировать</DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem variant="destructive" onClick={() => setDeleting(r)}><Trash2Icon />Удалить</DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {(creating || editing) && (
        <RuleDialog
          key={editing?.id ?? 'new'}
          open
          onOpenChange={(o) => {
            if (!o) {
              setCreating(false)
              setEditing(null)
            }
          }}
          rule={editing}
          defaults={{ categoryId: effectiveCategory ?? '' }}
          lockCategory={!!fixedCategoryId}
        />
      )}
      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          title={`Удалить правило «${deleting.name}»?`}
          description={`Будет удалено ${deleting.values.length} значений. Сообщения категории перестанут проверяться по этому правилу.`}
          confirmLabel="Удалить правило"
          destructive
          onConfirm={async () => {
            await api.deleteRule(deleting.id)
            await revalidate('rules', 'categories', 'category', 'category-changes')
            toast.success('Правило удалено')
          }}
        />
      )}
    </div>
  )
}
