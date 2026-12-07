'use client'

import { CheckIcon, ChevronsUpDownIcon, SearchIcon } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { useAiModels } from '@/lib/api/hooks'
import type { AiModelOption } from '@/lib/api/service'
import { AI_MODELS } from '@/lib/labels'
import { cn } from '@/lib/utils'

function formatPrice(n: number | null) {
  if (n === null) return '—'
  return n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2) : n.toPrecision(2)
}

/** Searchable list of the provider's real models; any typed id can still be used as-is. */
export function ModelPicker({
  id,
  value,
  onChange,
  invalid,
  placeholder = 'Выберите модель',
}: {
  id: string
  value: string
  onChange: (v: string) => void
  invalid?: boolean
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const { data, isLoading } = useAiModels()

  const all: AiModelOption[] = useMemo(
    () => (data?.models.length ? data.models : AI_MODELS.map((m) => ({ id: m.id, name: m.label, input: null, output: null }))),
    [data],
  )
  const current = all.find((m) => m.id === value)
  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const hits = words.length ? all.filter((m) => words.every((w) => `${m.id} ${m.name}`.toLowerCase().includes(w))) : all
    return hits.slice(0, 200)
  }, [all, query])
  const custom = query.trim().includes('/') && !all.some((m) => m.id === query.trim()) ? query.trim() : null
  const options = custom ? [{ id: custom, name: 'Использовать как есть', input: null, output: null }, ...filtered] : filtered
  const hasPrices = options.some((m) => m.input !== null)

  function pick(v: string) {
    onChange(v)
    setOpen(false)
    setQuery('')
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.max(0, Math.min(options.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      e.preventDefault()
      if (options[active]) pick(options[active].id)
    }
  }

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); setActive(0) }}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            className="h-auto min-h-9 w-full justify-between gap-2 px-3 py-1.5 text-left font-normal"
          />
        }
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-mono text-xs">{value || placeholder}</span>
          {current && current.name !== current.id && <span className="truncate text-[11px] text-muted-foreground">{current.name}</span>}
        </span>
        <ChevronsUpDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(28rem,calc(100vw-2rem))] gap-0 p-0">
        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0) }}
            onKeyDown={onKeyDown}
            placeholder={`Поиск среди ${all.length} моделей, например «nano» или «gemini flash»`}
            aria-label="Поиск модели"
            aria-controls={`${id}-list`}
            className="h-10 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
          {isLoading && <Spinner className="size-4" />}
        </div>
        {hasPrices && data?.priceUnit && (
          <div className="flex justify-end gap-3 border-b px-3 py-1 text-[11px] text-muted-foreground">
            <span>вход / выход, {data.priceUnit}</span>
          </div>
        )}
        <ul ref={listRef} id={`${id}-list`} role="listbox" aria-label="Модели" className="max-h-72 overflow-y-auto py-1">
          {options.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">Ничего не найдено</li>}
          {options.map((m, i) => (
            <li
              key={`${m.id}-${i}`}
              role="option"
              aria-selected={m.id === value}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(m.id)}
              className={cn('flex cursor-pointer items-center gap-2 px-3 py-1.5', i === active && 'bg-accent text-accent-foreground')}
            >
              <CheckIcon aria-hidden className={cn('size-3.5 shrink-0', m.id === value ? 'opacity-100' : 'opacity-0')} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-mono text-xs">{m.id}</span>
                {m.name !== m.id && <span className="truncate text-[11px] text-muted-foreground">{m.name}</span>}
              </span>
              {m.input !== null && (
                <span className="shrink-0 text-[11px] text-muted-foreground tabular">
                  {formatPrice(m.input)} / {formatPrice(m.output)}
                </span>
              )}
            </li>
          ))}
        </ul>
        {data?.error && <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">Список моделей провайдера недоступен ({data.error}). Можно ввести ID вручную.</p>}
      </PopoverContent>
    </Popover>
  )
}
