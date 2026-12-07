import { cn } from '@/lib/utils'

/** Account name with its work category in brackets; the bracket part is quieter so the name stays scannable. */
export function AccountName({ name, category, className }: { name: string; category?: string | null; className?: string }) {
  return (
    <span className={cn('min-w-0 truncate', className)}>
      {name}
      {category && <span className="font-normal text-muted-foreground"> ({category})</span>}
    </span>
  )
}
