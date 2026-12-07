import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowLeftIcon, FolderKanbanIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export const metadata: Metadata = {
  title: 'Страница не найдена',
  robots: { index: false },
}

export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 py-16 text-foreground">
      <div className="flex max-w-md flex-col items-center gap-8 text-center">
        <div aria-hidden className="relative flex size-48 items-center justify-center rounded-full border border-primary/25">
          <div className="absolute inset-6 rounded-full border border-primary/20" />
          <div className="absolute inset-12 rounded-full border border-primary/15" />
          <div className="absolute inset-0 rounded-full bg-[conic-gradient(from_0deg,transparent_0deg,transparent_270deg,color-mix(in_oklch,var(--primary)_35%,transparent)_360deg)] motion-safe:animate-spin motion-safe:[animation-duration:4s]" />
          <div className="absolute top-1/2 left-1/2 size-1.5 -translate-1/2 rounded-full bg-primary" />
          <span className="relative font-mono text-4xl font-medium tracking-tight tabular-nums">404</span>
        </div>

        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold text-balance">Сигнал не найден</h1>
          <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
            Такой страницы нет — возможно, ссылка устарела или её удалили. Радар просканировал всё вокруг и ничего не нашёл.
          </p>
        </div>

        <div className="flex flex-wrap justify-center gap-2">
          <Button render={<Link href="/" />} nativeButton={false} size="sm">
            <ArrowLeftIcon data-icon="inline-start" />
            На дашборд
          </Button>
          <Button render={<Link href="/categories" />} nativeButton={false} variant="outline" size="sm">
            <FolderKanbanIcon data-icon="inline-start" />
            К категориям
          </Button>
        </div>
      </div>
    </main>
  )
}
