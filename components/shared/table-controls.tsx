'use client'

import { useEffect, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

const ALL = '__all'

export interface Option {
  value: string
  label: string
}

/** Компактный фильтр-селект. Пустое значение означает «все». */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
  className,
}: {
  label: string
  value: string | undefined
  onChange: (value: string | undefined) => void
  options: Option[]
  allLabel: string
  className?: string
}) {
  const items = [{ value: ALL, label: allLabel }, ...options]
  return (
    <Select
      items={items}
      value={value ?? ALL}
      onValueChange={(v) => onChange(!v || v === ALL ? undefined : String(v))}
    >
      <SelectTrigger size="sm" aria-label={label} className={cn('min-w-36 max-w-56', value && 'border-primary/40 bg-accent/60', className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {items.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  className,
  delay = 250,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  className?: string
  delay?: number
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  useEffect(() => {
    if (draft === value) return
    const t = setTimeout(() => onChange(draft), delay)
    return () => clearTimeout(t)
  }, [draft, value, onChange, delay])

  return (
    <InputGroup className={cn('h-7 w-full sm:w-64', className)}>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="text-[13px]"
      />
      {draft && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs" aria-label="Очистить поиск" onClick={() => { setDraft(''); onChange('') }}>
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

export function Toolbar({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap items-center gap-2 border-b px-3 py-2', className)}>{children}</div>
}

export function TablePagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizes = [25, 50, 100],
}: {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  onPageSizeChange?: (size: number) => void
  pageSizes?: number[]
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(total, page * pageSize)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
      <span className="tabular">
        {formatNumber(from)}–{formatNumber(to)} из {formatNumber(total)}
      </span>
      <div className="flex items-center gap-2">
        {onPageSizeChange && (
          <Select
            items={pageSizes.map((s) => ({ value: String(s), label: `${s} на странице` }))}
            value={String(pageSize)}
            onValueChange={(v) => onPageSizeChange(Number(v))}
          >
            <SelectTrigger size="sm" aria-label="Строк на странице" className="text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {pageSizes.map((s) => (
                  <SelectItem key={s} value={String(s)}>
                    {s} на странице
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
        <span className="tabular">
          Стр. {page} из {pages}
        </span>
        <Button variant="outline" size="icon-sm" aria-label="Предыдущая страница" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeftIcon />
        </Button>
        <Button variant="outline" size="icon-sm" aria-label="Следующая страница" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  )
}

/** Активный фильтр, пришедший по ссылке из связанной сущности. */
export function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border border-primary/30 bg-accent pl-2 pr-0.5 text-xs text-accent-foreground">
      {label}
      <Button variant="ghost" size="icon-xs" aria-label={`Сбросить фильтр: ${label}`} onClick={onClear}>
        <XIcon />
      </Button>
    </span>
  )
}
