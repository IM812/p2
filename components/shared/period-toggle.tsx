'use client'

import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { periodLabel } from '@/lib/labels'
import type { Period } from '@/lib/types'

const PERIODS: Period[] = ['today', '7d', '30d']

export function PeriodToggle({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <ToggleGroup
      value={[value]}
      onValueChange={(v) => v[0] && onChange(v[0] as Period)}
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Период"
    >
      {PERIODS.map((p) => (
        <ToggleGroupItem key={p} value={p} className="px-2.5 text-xs">
          {periodLabel[p]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
