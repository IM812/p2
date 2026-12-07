'use client'

import { CheckIcon, TriangleAlertIcon } from 'lucide-react'
import { FieldDescription, FieldError, FieldLabel, Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { BotChatView } from '@/lib/api/service'

const chatIdInput = (v: string) => v.replace(/[^\d-]/g, '')

/** Confirms a typed ID against the groups the bot knows, so a typo is visible before saving. */
function ChatMatch({ chats, chatId, botUsername }: { chats: BotChatView[]; chatId: string; botUsername?: string | null }) {
  if (!chatId) return null
  const chat = chats.find((c) => c.chatId === chatId)
  if (chat) {
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
        <span className="truncate">
          {chat.title}
          {chat.isForum ? ' · с топиками' : ''}
        </span>
        {!chat.canPost && <span className="shrink-0 text-destructive"> · нет прав писать</span>}
      </span>
    )
  }
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {botUsername ? `@${botUsername}` : 'Бот'} ещё не видел эту группу — проверьте ID или добавьте бота в группу.
    </span>
  )
}

function TopicMatch({ chat, topic }: { chat: BotChatView | undefined; topic: string }) {
  const name = topic && chat?.isForum ? chat.topics.find((t) => String(t.topicId) === topic)?.name : null
  if (!name) return null
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
      <span className="truncate">{name}</span>
    </span>
  )
}

export function BotGroupField({
  chats,
  value,
  onChange,
  error,
  botUsername,
  useTopics,
  id = 'd-bot-chat',
  label = 'ID группы',
}: {
  chats: BotChatView[]
  value: string
  onChange: (v: string) => void
  error?: string
  botUsername?: string | null
  useTopics: boolean
  id?: string
  label?: string
}) {
  return (
    <Field data-invalid={!!error || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        className="font-mono"
        placeholder={useTopics ? '-1001234567890' : '-1234567890'}
        value={value}
        onChange={(e) => onChange(chatIdInput(e.target.value))}
        aria-invalid={!!error || undefined}
      />
      <ChatMatch chats={chats} chatId={value} botUsername={botUsername} />
      {error ? (
        <FieldError>{error}</FieldError>
      ) : (
        <FieldDescription>
          Добавьте {botUsername ? `@${botUsername}` : 'бота'} в группу — он сам напишет туда её ID.
          {useTopics && (
            <>
              {' '}
              ID топика бот присылает в ответ на <span className="font-mono">/id</span>, написанный в этом топике.
            </>
          )}
        </FieldDescription>
      )}
    </Field>
  )
}

/** Whether a stream's group can have topics: known groups say so; an unknown ID must be a supergroup (-100…). */
export function streamHasTopics(chats: BotChatView[], ownChatId: string, mainUseTopics: boolean) {
  if (!ownChatId) return mainUseTopics
  return chats.find((c) => c.chatId === ownChatId)?.isForum ?? ownChatId.startsWith('-100')
}

/** Group + topic for one stream. An empty group means the category's main group. */
export function StreamTargetField({
  id,
  chats,
  mainChatId,
  mainUseTopics,
  chatId,
  topic,
  onChange,
  chatError,
  topicError,
  action,
}: {
  id: string
  chats: BotChatView[]
  mainChatId: string
  mainUseTopics: boolean
  chatId: string
  topic: string
  onChange: (next: { chatId: string; topic: string }) => void
  chatError?: string
  topicError?: string
  action: React.ReactNode
}) {
  const effective = chatId || mainChatId
  const effectiveChat = chats.find((c) => c.chatId === effective)
  const hasTopics = streamHasTopics(chats, chatId, mainUseTopics)
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <Field data-invalid={!!chatError || undefined} className="flex-1">
          <FieldLabel htmlFor={`${id}-chat`} className="text-xs">
            ID группы
          </FieldLabel>
          <Input
            id={`${id}-chat`}
            inputMode="numeric"
            autoComplete="off"
            className="h-8 font-mono"
            placeholder={mainChatId ? `Пусто — основная (${mainChatId})` : '-1001234567890'}
            value={chatId}
            onChange={(e) => onChange({ chatId: chatIdInput(e.target.value), topic: '' })}
            aria-invalid={!!chatError || undefined}
          />
          {chatError ? <FieldError>{chatError}</FieldError> : <ChatMatch chats={chats} chatId={effective} />}
        </Field>
        {hasTopics && (
          <BotTopicField id={`${id}-topic`} chat={effectiveChat} value={topic} onChange={(v) => onChange({ chatId, topic: v })} error={topicError} />
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{hasTopics ? 'Пустой топик — общий чат группы' : 'Без топиков — в общий чат группы'}</p>
        {action}
      </div>
    </div>
  )
}

export function BotTopicField({
  id,
  chat,
  value,
  onChange,
  error,
  label = 'ID топика',
}: {
  id: string
  label?: string
  chat: BotChatView | undefined
  value: string
  onChange: (v: string) => void
  error?: string
}) {
  return (
    <Field data-invalid={!!error || undefined} className="flex-1">
      <FieldLabel htmlFor={id} className="text-xs">
        {label}
      </FieldLabel>
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="off"
        className="h-8 font-mono"
        placeholder={chat && !chat.isForum ? 'В группе нет топиков' : 'Пусто — общий чат группы'}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
        aria-invalid={!!error || undefined}
      />
      {error ? <FieldError>{error}</FieldError> : <TopicMatch chat={chat} topic={value} />}
    </Field>
  )
}
