'use client'

import { useMemo, useState } from 'react'
import { ClipboardPasteIcon, PlusIcon, SearchIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Textarea } from '@/components/ui/textarea'
import { normalizeText } from '@/lib/filter-engine'
import { pluralize } from '@/lib/format'
import { cn } from '@/lib/utils'

function splitValues(raw: string) {
  return raw
    .split(/[\n,;]+/)
    .map((v) => v.trim())
    .filter(Boolean)
}

function TokenText({ value }: { value: string }) {
  const parts = value.split(/\s+\+\s+/)
  return (
    <span className="min-w-0 py-0.5 [overflow-wrap:anywhere]">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span className="mx-1 rounded-sm bg-primary/15 px-1 font-semibold text-primary">+</span>}
          {part.split('|').map((word, j) => (
            <span key={j}>
              {j > 0 && (
                <>
                  <span className="opacity-40">|</span>
                  <wbr />
                </>
              )}
              {word}
            </span>
          ))}
        </span>
      ))}
    </span>
  )
}

/**
 * Редактор списка значений, рассчитанный на сотни элементов:
 * массовая вставка, удаление дублей, поиск по списку.
 */
export function TokenEditor({
  values,
  onChange,
  placeholder = 'Добавить значение',
  invalid,
  tone = 'default',
  id,
}: {
  values: string[]
  onChange: (values: string[]) => void
  placeholder?: string
  invalid?: boolean
  tone?: 'default' | 'exclude'
  id?: string
}) {
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulk, setBulk] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  const existing = useMemo(() => new Set(values.map(normalizeText)), [values])
  const visible = useMemo(() => {
    const q = normalizeText(query.trim())
    return q ? values.filter((v) => normalizeText(v).includes(q)) : values
  }, [values, query])

  function add(raw: string) {
    const incoming = splitValues(raw)
    const seen = new Set(existing)
    const fresh: string[] = []
    for (const v of incoming) {
      const key = normalizeText(v)
      if (seen.has(key)) continue
      seen.add(key)
      fresh.push(v)
    }
    const dupes = incoming.length - fresh.length
    if (fresh.length) onChange([...values, ...fresh])
    setNotice(
      fresh.length === 0 && incoming.length > 0
        ? 'Все значения уже есть в списке'
        : dupes > 0
          ? `Добавлено ${fresh.length}, пропущено дублей: ${dupes}`
          : null,
    )
  }

  return (
    <div className={cn('flex flex-col rounded-md border bg-card', invalid && 'border-destructive')}>
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        <InputGroup className="h-7 min-w-48 flex-1">
          <InputGroupInput
            id={id}
            value={draft}
            placeholder={placeholder}
            aria-invalid={invalid || undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                add(draft)
                setDraft('')
              }
            }}
            className="text-[13px]"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="xs"
              disabled={!draft.trim()}
              onClick={() => {
                add(draft)
                setDraft('')
              }}
            >
              <PlusIcon data-icon="inline-start" />
              Добавить
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <Button type="button" size="sm" variant="ghost" onClick={() => setBulkOpen((o) => !o)} aria-expanded={bulkOpen}>
          <ClipboardPasteIcon data-icon="inline-start" />
          Вставить списком
        </Button>
      </div>

      {bulkOpen && (
        <div className="flex flex-col gap-2 border-b bg-muted/40 p-2">
          <Textarea
            value={bulk}
            onChange={(e) => setBulk(e.target.value)}
            rows={4}
            placeholder={'Каждое значение с новой строки или через запятую.\nДубли будут пропущены автоматически.'}
            className="font-mono text-xs"
            aria-label="Список значений для вставки"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setBulk(''); setBulkOpen(false) }}>
              Отмена
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!bulk.trim()}
              onClick={() => {
                add(bulk)
                setBulk('')
                setBulkOpen(false)
              }}
            >
              Добавить {splitValues(bulk).length || ''}
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-2 pt-2 text-xs text-muted-foreground">
        <span>{pluralize(values.length, ['значение', 'значения', 'значений'])}</span>
        {values.length > 12 && (
          <label className="flex items-center gap-1">
            <SearchIcon aria-hidden className="size-3" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Найти в списке"
              className="w-32 bg-transparent outline-none placeholder:text-muted-foreground/70"
              aria-label="Найти в списке значений"
            />
          </label>
        )}
      </div>
      {notice && <p className="px-2 pt-1 text-xs text-warning">{notice}</p>}

      <ul className="flex max-h-80 flex-wrap content-start items-start gap-1.5 overflow-y-auto p-2" aria-label="Значения">
        {visible.length === 0 && (
          <li className="text-xs text-muted-foreground">{values.length === 0 ? 'Список пуст — добавьте первое значение.' : 'Ничего не найдено.'}</li>
        )}
        {visible.map((v) => (
          <li
            key={v}
            className={cn(
              'flex min-h-6 max-w-full items-start gap-0.5 rounded-sm border pl-1.5 font-mono text-xs leading-5',
              tone === 'exclude' ? 'border-destructive/20 bg-danger-soft text-destructive' : 'bg-muted text-foreground',
            )}
          >
            <TokenText value={v} />
            <button
              type="button"
              onClick={() => onChange(values.filter((x) => x !== v))}
              aria-label={`Удалить «${v}»`}
              className="inline-flex size-5 shrink-0 items-center justify-center self-start rounded-sm opacity-60 hover:bg-foreground/10 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <XIcon className="size-3" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
