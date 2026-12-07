'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowRightIcon, LogOutIcon, PauseIcon, PlayIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ErrorState } from '@/components/shared/data-states'
import { CopyButton, DetailList, Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { api, errorMessage, revalidate, useChat, useMessages } from '@/lib/api/hooks'
import { useCategoryOptions } from '@/lib/api/options'
import { formatNumber } from '@/lib/format'
import { chatStatusMeta, chatTypeLabel, outcomeMeta } from '@/lib/labels'
import type { ID } from '@/lib/types'
import { runBulk } from './actions'

export function ChatSheet({ chatId, onOpenChange }: { chatId: ID | null; onOpenChange: (open: boolean) => void }) {
  const { data: chat, error, mutate } = useChat(chatId)
  const { data: recent } = useMessages(chatId ? { chatId, pageSize: 5 } : null)
  const categoryOptions = useCategoryOptions()
  const [pending, setPending] = useState<string | null>(null)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  async function act(kind: string, patch: Parameters<typeof runBulk>[1]) {
    if (!chat) return
    setPending(kind)
    try {
      await runBulk([chat.id], patch)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  const loaded = chat && chat.id === chatId
  const canStart = loaded && chat.categoryId && chat.status !== 'active' && chat.status !== 'access_error' && chat.status !== 'unavailable'

  return (
    <Sheet open={chatId !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle className="pr-8">{loaded ? chat.title : 'Загрузка чата…'}</SheetTitle>
          <SheetDescription>{loaded ? `${chatTypeLabel[chat.type]}${chat.username ? ` · @${chat.username}` : ''}` : ' '}</SheetDescription>
        </SheetHeader>

        {error && (
          <div className="p-5">
            <ErrorState error={error} onRetry={() => mutate()} />
          </div>
        )}
        {!loaded && !error && (
          <div className="flex flex-col gap-3 p-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        )}

        {loaded && (
          <div className="flex flex-col gap-5 p-5">
            {(chat.status === 'access_error' || chat.status === 'unavailable') && (
              <Alert variant="destructive">
                <AlertDescription>
                  {chat.status === 'access_error'
                    ? 'Аккаунт не может читать сообщения: вероятно, он удалён из участников или чат стал приватным. Проверьте журнал событий.'
                    : 'Чат недоступен в Telegram: удалён или скрыт. Мониторинг невозможен.'}
                </AlertDescription>
              </Alert>
            )}
            {chat.status === 'pending' && (
              <Alert>
                <AlertDescription>Назначьте категорию, чтобы включить мониторинг этого чата.</AlertDescription>
              </Alert>
            )}

            <DetailList
              items={[
                { label: 'Статус', value: <StatusBadge meta={chatStatusMeta[chat.status]} /> },
                {
                  label: 'Telegram ID',
                  value: (
                    <span className="inline-flex items-center gap-1">
                      <Mono className="text-foreground">{chat.telegramId}</Mono>
                      <CopyButton value={chat.telegramId} label="Скопировать ID" />
                    </span>
                  ),
                },
                { label: 'Аккаунт', value: <Link className="text-primary hover:underline" href={`/accounts/${chat.accountId}`}>{chat.accountName}</Link> },
                {
                  label: 'Категория',
                  value: chat.categoryId ? (
                    <Link className="text-primary hover:underline" href={`/categories/${chat.categoryId}`}>{chat.categoryName}</Link>
                  ) : (
                    <span className="text-muted-foreground">Не назначена</span>
                  ),
                },
                { label: 'Обработано', value: <span className="tabular">{formatNumber(chat.messagesProcessed)} сообщений</span> },
                { label: 'Активность', value: <RelativeTime iso={chat.lastActivityAt} /> },
              ]}
            />

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">Управление</span>
              <div className="flex flex-wrap gap-2">
                {chat.status === 'active' ? (
                  <Button size="sm" variant="outline" disabled={!!pending} onClick={() => act('off', { status: 'stopped' })}>
                    {pending === 'off' ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
                    Остановить мониторинг
                  </Button>
                ) : chat.status === 'unavailable' || chat.status === 'access_error' ? null : (
                  <Button size="sm" disabled={!canStart || !!pending} onClick={() => act('on', { status: 'active' })}>
                    {pending === 'on' ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                    Включить мониторинг
                  </Button>
                )}
                <Select
                  items={categoryOptions}
                  value={chat.categoryId}
                  onValueChange={(v) => v && v !== chat.categoryId && act('cat', { categoryId: v as string })}
                >
                  <SelectTrigger size="sm" aria-label="Категория чата" className="min-w-48">
                    <SelectValue placeholder="Назначить категорию" />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false}>
                    <SelectGroup>
                      {categoryOptions.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <Separator />

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Последние сообщения</span>
                <Button size="xs" variant="ghost" render={<Link href={`/applications?view=all&chat=${chat.id}`} />} nativeButton={false}>
                  Все сообщения
                  <ArrowRightIcon data-icon="inline-end" />
                </Button>
              </div>
              {!recent && <Skeleton className="h-24 w-full" />}
              {recent && recent.items.length === 0 && <p className="text-sm text-muted-foreground">Сообщений из этого чата ещё не поступало.</p>}
              <ul className="divide-y rounded-md border">
                {recent?.items.map((m) => (
                  <li key={m.message.id}>
                    <Link href={`/applications/${m.message.id}`} className="flex flex-col gap-1 px-3 py-2 text-[13px] hover:bg-muted/60">
                      <span className="line-clamp-2">{m.message.text}</span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        <StatusBadge meta={outcomeMeta[m.message.result.outcome]} />
                        <RelativeTime iso={m.message.receivedAt} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" render={<Link href={`/events?chat=${chat.id}`} />} nativeButton={false}>
                События этого чата
              </Button>
              {chat.status !== 'unavailable' && (
                <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmLeave(true)}>
                  <LogOutIcon data-icon="inline-start" />
                  Выйти из чата
                </Button>
              )}
              <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                <Trash2Icon data-icon="inline-start" />
                Удалить
              </Button>
            </div>
            <ConfirmDialog
              open={confirmDelete}
              onOpenChange={setConfirmDelete}
              destructive
              title={`Удалить «${chat.title}» из панели?`}
              description="Чат и его сообщения будут удалены из панели. Из Telegram аккаунт не выходит: если он всё ещё состоит в чате, тот вернётся после обновления списка."
              confirmLabel="Удалить"
              onConfirm={async () => {
                await api.deleteChats([chat.id])
                onOpenChange(false)
                await revalidate('chats', 'chat', 'account', 'accounts', 'categories', 'category', 'overview', 'events')
                toast.success('Чат удалён')
              }}
            />
            <ConfirmDialog
              open={confirmLeave}
              onOpenChange={setConfirmLeave}
              destructive
              title={`Выйти из «${chat.title}»?`}
              description={`Аккаунт ${chat.accountName} покинет чат в Telegram, мониторинг прекратится. Вернуться можно по ссылке через «Вступить в чат».`}
              confirmLabel="Выйти из чата"
              onConfirm={async () => {
                await api.leaveChat(chat.id)
                await revalidate('chats', 'chat', 'account', 'events')
                toast.success('Аккаунт вышел из чата')
              }}
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
