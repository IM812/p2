'use client'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

export function SaveBar({ dirty, saving, onReset }: { dirty: boolean; saving: boolean; onReset: () => void }) {
  return (
    <div
      className={cn(
        'sticky top-12 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 backdrop-blur transition-colors',
        dirty ? 'border-primary/40 bg-primary/5' : 'bg-background/95',
      )}
    >
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {dirty ? <span className="font-medium text-foreground">Есть несохранённые изменения</span> : 'Все изменения сохранены'}
      </p>
      <div className="flex items-center gap-2">
        {dirty && (
          <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={saving}>
            Отменить
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!dirty || saving}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
      </div>
    </div>
  )
}

export function SectionTitle({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <Icon aria-hidden className="size-4 text-muted-foreground" />
      {children}
    </span>
  )
}

/** Integer input kept as text while typing; parsed on save. */
export function NumberField({
  id,
  value,
  onChange,
  className,
  invalid,
}: {
  id: string
  value: number
  onChange: (v: number) => void
  className?: string
  invalid?: boolean
}) {
  return (
    <input
      id={id}
      inputMode="numeric"
      value={Number.isFinite(value) ? String(value) : ''}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, '').slice(0, 6)
        onChange(digits === '' ? 0 : Number(digits))
      }}
      aria-invalid={invalid || undefined}
      className={cn(
        'h-8 w-full max-w-32 rounded-lg border border-input bg-transparent px-2.5 text-sm tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30',
        className,
      )}
    />
  )
}
