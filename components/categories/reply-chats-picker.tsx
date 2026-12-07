'use client'

import { useMemo, useState } from 'react'
import { SearchIcon } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { FieldDescription, FieldError } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useChats } from '@/lib/api/hooks'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'

/** Which chats a role answers in: all of its accounts' chats, or only the ticked ones (stored as Telegram IDs). */
export function ReplyChatsPicker({
  id,
  accountIds,
  limited,
  onLimitedChange,
  value,
  onChange,
  error,
  roleLabel,
}: {
  id: string
  accountIds: ID[]
  limited: boolean
  onLimitedChange: (limited: boolean) => void
  value: string[]
  onChange: (telegramIds: string[]) => void
  error?: string
  roleLabel: string
}) {
  const [search, setSearch] = useState('')
  const query = useMemo(
    () => (limited && accountIds.length ? { accountIds, search, sort: 'title' as const, dir: 'asc' as const, pageSize: 100 } : null),
    [limited, accountIds, search],
  )
  const { data } = useChats(query)
  const chats = useMemo(() => {
    const seen = new Set<string>()
    return (data?.items ?? []).filter((c) => (seen.has(c.telegramId) ? false : (seen.add(c.telegramId), true)))
  }, [data])
  const toggle = (telegramId: string, on: boolean) => onChange(on ? [...value, telegramId] : value.filter((v) => v !== telegramId))

  return (
    <div className="flex flex-col gap-2">
      <ToggleGroup
        value={[limited ? 'selected' : 'all']}
        onValueChange={(v) => v[0] && onLimitedChange(v[0] === 'selected')}
        variant="outline"
        size="sm"
        spacing={0}
        aria-label={`В каких чатах отвечает ${roleLabel}`}
      >
        <ToggleGroupItem value="all" className="px-3">
          Во всех чатах
        </ToggleGroupItem>
        <ToggleGroupItem value="selected" className="px-3">
          Только в выбранных{limited && value.length > 0 ? ` · ${value.length}` : ''}
        </ToggleGroupItem>
      </ToggleGroup>

      {limited && (
        <div className={cn('flex flex-col gap-2 rounded-md border p-2', error && 'border-destructive')}>
          {accountIds.length === 0 ? (
            <p className="px-1 py-2 text-xs text-muted-foreground">Сначала выберите аккаунты выше — чаты берутся из них.</p>
          ) : (
            <>
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon aria-hidden />
                </InputGroupAddon>
                <InputGroupInput id={id} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Найти чат" aria-label="Поиск чата" />
              </InputGroup>
              {!data ? (
                <Skeleton className="h-24 w-full" />
              ) : chats.length === 0 ? (
                <p className="px-1 py-2 text-xs text-muted-foreground">Чатов не найдено.</p>
              ) : (
                <ul className="flex max-h-56 flex-col overflow-y-auto rounded-md border">
                  {chats.map((c) => {
                    const checked = value.includes(c.telegramId)
                    return (
                      <li key={c.telegramId} className="border-b last:border-b-0">
                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                          <Checkbox checked={checked} onCheckedChange={(v) => toggle(c.telegramId, v === true)} />
                          <span className="min-w-0 flex-1 truncate">{c.title}</span>
                          {c.username && <span className="shrink-0 text-xs text-muted-foreground">@{c.username}</span>}
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )}
              {data && data.total > chats.length && (
                <p className="text-xs text-muted-foreground">Показаны первые 100 — уточните поиск, чтобы найти нужный чат.</p>
              )}
            </>
          )}
        </div>
      )}

      {error ? (
        <FieldError>{error}</FieldError>
      ) : (
        <FieldDescription>
          {limited
            ? value.length
              ? `Отвечает только в выбранных чатах (${value.length}); заявки из остальных чатов остаются без ответа.`
              : 'Отметьте хотя бы один чат.'
            : 'Отвечает на заявки из любых чатов.'}
        </FieldDescription>
      )}
    </div>
  )
}
