import { CornerDownRightIcon } from 'lucide-react'
import type { MessageThread, ThreadMessage } from '@/lib/types'

function Line({ m }: { m: ThreadMessage }) {
  return (
    <li className="flex flex-col gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">
        {m.author || 'Без имени'}
        {m.sameAuthor && <span className="font-normal"> · автор заявки</span>}
      </span>
      <span className="text-sm leading-relaxed whitespace-pre-wrap text-pretty line-clamp-4">{m.text}</span>
    </li>
  )
}

/** What the AI saw around the message: preceding chat lines and the message it replies to. */
export function MessageThreadContext({ thread }: { thread: MessageThread | null }) {
  if (!thread || (!thread.replyTo && thread.before.length === 0)) return null
  return (
    <div className="flex flex-col gap-3 rounded-md border border-dashed bg-muted/40 p-3">
      <p className="text-xs font-medium text-muted-foreground">Контекст, который видел AI</p>
      {thread.before.length > 0 && (
        <ol className="flex flex-col gap-2" aria-label="Предыдущие сообщения в чате">
          {thread.before.map((m, i) => (
            <Line key={i} m={m} />
          ))}
        </ol>
      )}
      {thread.replyTo && (
        <div className="flex gap-2 border-l-2 border-primary/60 pl-2">
          <CornerDownRightIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-xs text-muted-foreground">В ответ на</span>
            <ul>
              <Line m={thread.replyTo} />
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
