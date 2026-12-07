'use client'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  FULL_ACCESS,
  LEVEL_LABELS,
  ROLE_PRESETS,
  SECTIONS,
  SECTION_HINTS,
  SECTION_LABELS,
  levelOf,
  type Level,
  type Permissions,
} from '@/lib/permissions'

const LEVELS: Level[] = ['none', 'view', 'edit']
const LEVEL_ITEMS = LEVELS.map((l) => ({ value: l, label: LEVEL_LABELS[l] }))

export function PermissionEditor({
  value,
  onChange,
  disabled,
  maxPermissions,
}: {
  value: Permissions
  onChange: (next: Permissions) => void
  disabled?: boolean
  /** Права того, кто выдаёт доступ: выше своих выдать нельзя. */
  maxPermissions?: Permissions
}) {
  function set(section: (typeof SECTIONS)[number], level: Level) {
    const next = { ...value }
    if (level === 'none') delete next[section]
    else next[section] = level
    onChange(next)
  }

  const rank = { none: 0, view: 1, edit: 2 } as const

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">Шаблон:</span>
        {ROLE_PRESETS.map((p) => (
          <Button key={p.id} type="button" size="xs" variant="outline" title={p.description} disabled={disabled} onClick={() => onChange(p.permissions)}>
            {p.label}
          </Button>
        ))}
        {(!maxPermissions || maxPermissions.admins === 'edit') && (
          <Button type="button" size="xs" variant="outline" title="Все разделы, включая управление администраторами" disabled={disabled} onClick={() => onChange(FULL_ACCESS)}>
            Полный доступ
          </Button>
        )}
      </div>
      <ul className="divide-y rounded-lg border">
        {SECTIONS.map((s) => {
          const ceiling = maxPermissions ? levelOf(maxPermissions, s) : 'edit'
          const items = LEVEL_ITEMS.filter((i) => rank[i.value] <= rank[ceiling])
          return (
            <li key={s} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{SECTION_LABELS[s]}</span>
                <span className="text-xs text-muted-foreground">{SECTION_HINTS[s]}</span>
              </div>
              <Select items={items} value={levelOf(value, s)} onValueChange={(v) => v && set(s, v as Level)} disabled={disabled}>
                <SelectTrigger size="sm" className="w-full sm:w-52" aria-label={`Доступ: ${SECTION_LABELS[s]}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    {items.map((i) => (
                      <SelectItem key={i.value} value={i.value}>
                        {i.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
