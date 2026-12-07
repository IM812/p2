'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LibraryIcon, MessagesSquareIcon, TelescopeIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

const ITEMS = [
  {
    href: '/chats',
    label: 'Где аккаунты сейчас',
    hint: 'Фактические чаты аккаунтов: мониторинг, категории, статистика',
    icon: MessagesSquareIcon,
  },
  {
    href: '/catalog',
    label: 'Каталог и вступления',
    hint: 'Список, где аккаунты должны быть: очередь вступлений, исключения',
    icon: LibraryIcon,
  },
  {
    href: '/discovery',
    label: 'Поиск новых',
    hint: 'Найти группы по теме и добавить их в каталог',
    icon: TelescopeIcon,
  },
]

/** One "Чаты" section split into three steps: find → plan (catalog) → actual membership. */
export function ChatsSubnav() {
  const pathname = usePathname()
  return (
    <nav aria-label="Разделы чатов" className="px-4 pt-5 md:px-6">
      <ul className="grid gap-2 sm:grid-cols-3">
        {ITEMS.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex h-full items-start gap-3 rounded-xl border px-3 py-2.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active ? 'border-primary/40 bg-primary/10' : 'bg-card/60 hover:bg-card',
                )}
              >
                <item.icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className={cn('text-sm', active ? 'font-semibold text-foreground' : 'font-medium')}>{item.label}</span>
                  <span className="text-xs leading-snug text-muted-foreground text-pretty">{item.hint}</span>
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
