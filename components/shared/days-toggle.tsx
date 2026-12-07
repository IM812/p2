'use client'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export function DaysToggle({ value, onChange, options = [7, 30, 90] }: { value: number; onChange: (d: number) => void; options?: number[] }) {
  return (
    <ToggleGroup
      value={[String(value)]}
      onValueChange={(v) => v[0] && onChange(Number(v[0]))}
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Период"
    >
      {options.map((d) => (
        <ToggleGroupItem key={d} value={String(d)} className="px-2.5 text-xs">
          {d} дн.
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
