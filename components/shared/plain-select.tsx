'use client'

import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export interface SelectOption {
  value: string
  label: string
}

/** Base UI Select needs `items` so the trigger shows the label instead of the raw value. */
export function PlainSelect({
  id,
  items,
  value,
  onChange,
  className,
  ariaLabel,
}: {
  id?: string
  items: SelectOption[]
  value: string
  onChange: (v: string) => void
  className?: string
  ariaLabel?: string
}) {
  return (
    <Select items={items} value={value} onValueChange={(v) => v != null && onChange(String(v))}>
      <SelectTrigger id={id} className={className} aria-label={ariaLabel}>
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
  )
}
