'use client'

import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowRightIcon, CheckIcon, EyeOffIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useSetupStatus } from '@/lib/api/hooks'
import { useAccess } from '@/lib/use-access'
import type { SetupStepId } from '@/lib/api/service'
import { cn } from '@/lib/utils'

const STEP_META: Record<SetupStepId, { title: string; href: string; action: string }> = {
  telegram: { title: 'Ключи Telegram API', href: '/settings', action: 'Настройки' },
  account: { title: 'Аккаунт-парсер', href: '/accounts', action: 'Аккаунты' },
  ai: { title: 'Нейросеть', href: '/settings', action: 'Настройки' },
  bot: { title: 'Бот для заявок в группе', href: '/settings', action: 'Подключить' },
  category: { title: 'Категория: слова и промпт', href: '/categories', action: 'Категории' },
  delivery: { title: 'Группа и топики для категории', href: '/categories', action: 'Доставка' },
  chats: { title: 'Чаты для прослушивания', href: '/catalog', action: 'Каталог' },
}

export function SetupChecklist() {
  const { data } = useSetupStatus()
  const { me } = useAccess()
  const [pending, setPending] = useState(false)
  if (!data || data.ready || !me || me.prefs.hideSetup) return null
  const doneCount = data.steps.filter((s) => s.done).length
  const next = data.steps.find((s) => !s.done)

  async function hide() {
    setPending(true)
    try {
      await api.setMyPref('hideSetup', true)
      await revalidate('me')
      toast('Чек-лист скрыт', {
        description: 'Вернуть его можно в меню профиля.',
        action: {
          label: 'Вернуть',
          onClick: () =>
            api
              .setMyPref('hideSetup', false)
              .then(() => revalidate('me'))
              .catch((e) => toast.error(errorMessage(e))),
        },
      })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(false)
    }
  }

  return (
    <Section
      title="Запуск"
      description={`Готово ${doneCount} из ${data.steps.length}. Когда все шаги отмечены, заявки начнут приходить в группу бота.`}
      actions={
        <Button size="sm" variant="ghost" onClick={hide} disabled={pending}>
          <EyeOffIcon data-icon="inline-start" />
          Скрыть
        </Button>
      }
    >
      <ol className="flex flex-col divide-y">
        {data.steps.map((s, i) => {
          const meta = STEP_META[s.id]
          const isNext = s.id === next?.id
          return (
            <li key={s.id} className={cn('flex items-center gap-3 px-4 py-3', isNext && 'bg-muted/40')}>
              <span
                aria-hidden
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular',
                  s.done ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground',
                )}
              >
                {s.done ? <CheckIcon className="size-3.5" /> : i + 1}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn('text-sm font-medium', s.done && 'text-muted-foreground')}>
                  {meta.title}
                  <span className="sr-only">{s.done ? ' — выполнено' : ' — не выполнено'}</span>
                </span>
                <span className="truncate text-xs text-muted-foreground">{s.detail}</span>
              </span>
              {!s.done && (
                <Button size="sm" variant={isNext ? 'default' : 'ghost'} render={<Link href={meta.href} />} nativeButton={false}>
                  {meta.action}
                  <ArrowRightIcon data-icon="inline-end" />
                </Button>
              )}
            </li>
          )
        })}
      </ol>
    </Section>
  )
}
