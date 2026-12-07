import type { Metadata } from 'next'
import { FilterIcon, RadarIcon, SendIcon, SparklesIcon, UsersRoundIcon } from 'lucide-react'
import { LoginForm } from '@/components/auth/login-form'
import { isAdminAuthConfigured } from '@/lib/server/admin-auth'

export const metadata: Metadata = { title: 'Вход' }
export const dynamic = 'force-dynamic'

const STAGES = [
  { icon: UsersRoundIcon, title: 'Аккаунты читают чаты', text: 'Группы и каналы из каталога, с паузами и без спам-блоков' },
  { icon: FilterIcon, title: 'Фильтр по словам', text: 'Ключевые и стоп-слова отсекают шум' },
  { icon: SparklesIcon, title: 'AI-проверка', text: 'Отличает реальный запрос от болтовни' },
  { icon: SendIcon, title: 'Действие', text: 'ЛС, ответ в чате, комментарий в канале или инвайт' },
]

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/'
  return (
    <main className="grid min-h-svh bg-background lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-sidebar p-10 text-sidebar-foreground lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground">
            <RadarIcon aria-hidden className="size-5" />
          </span>
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-sidebar-accent-foreground">Parser Control Center</span>
            <span className="text-xs text-sidebar-muted">Поиск заявок в Telegram</span>
          </div>
        </div>

        <div className="flex max-w-md flex-col gap-8">
          <h2 className="text-3xl leading-tight font-semibold text-balance text-sidebar-accent-foreground">
            Каждое сообщение проходит путь от чата до заявки.
          </h2>
          <ol className="flex flex-col">
            {STAGES.map((s, i) => (
              <li key={s.title} className="relative flex gap-4 pb-6 last:pb-0">
                {i < STAGES.length - 1 && <span aria-hidden className="absolute top-10 bottom-0 left-5 w-px border-l border-dashed border-sidebar-border" />}
                <span className="relative flex size-10 shrink-0 items-center justify-center rounded-xl border border-sidebar-border bg-sidebar-accent text-sidebar-primary">
                  <s.icon aria-hidden className="size-4" />
                </span>
                <span className="flex flex-col gap-0.5 pt-1">
                  <span className="text-sm font-medium text-sidebar-accent-foreground">{s.title}</span>
                  <span className="text-sm leading-relaxed text-sidebar-muted">{s.text}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>

        <p className="font-mono text-xs text-sidebar-muted">Доступ только для администраторов рабочего пространства</p>
      </aside>

      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="flex w-full max-w-sm flex-col gap-8">
          <div className="flex items-center gap-3 lg:hidden">
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <RadarIcon aria-hidden className="size-5" />
            </span>
            <span className="text-sm font-semibold">Parser Control Center</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-balance">Вход в панель</h1>
            <p className="text-sm leading-relaxed text-muted-foreground">Введите логин и пароль администратора.</p>
          </div>
          <LoginForm next={safeNext} configured={isAdminAuthConfigured()} />
        </div>
      </div>
    </main>
  )
}
